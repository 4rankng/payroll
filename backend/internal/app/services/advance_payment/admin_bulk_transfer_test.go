package advance_payment

import (
	"context"
	"fmt"
	"log/slog"
	"testing"
	"time"

	"github.com/xuri/excelize/v2"

	"api-server/internal/domain"
)

// Fakes embed the repository interfaces so only the methods ProcessBankResult
// uses carry behavior; an unexpected call panics on the nil embedded interface.

type stubTransactionCodeRepo struct {
	domain.TransactionCodeRepository
	byCode map[string]*domain.TransactionCode
}

func (s *stubTransactionCodeRepo) GetByCode(_ context.Context, code string) (*domain.TransactionCode, error) {
	tc, ok := s.byCode[code]
	if !ok {
		return nil, fmt.Errorf("transaction code %s not found", code)
	}
	return tc, nil
}

type stubRequestRepo struct {
	domain.AdvancePaymentRequestRepository
	requests    map[uint64]*domain.AdvancePaymentRequest
	batchCalls  int
	linkedTxIDs map[uint64]uint
}

func (s *stubRequestRepo) GetByIDsLean(_ context.Context, ids []uint64) ([]*domain.AdvancePaymentRequest, error) {
	out := make([]*domain.AdvancePaymentRequest, 0, len(ids))
	for _, id := range ids {
		if r, ok := s.requests[id]; ok {
			out = append(out, r)
		}
	}
	return out, nil
}

func (s *stubRequestRepo) BatchUpdateStatus(_ context.Context, ids []uint64, status domain.AdvancePaymentRequestStatus, _ string, paidAt *time.Time) error {
	s.batchCalls++
	for _, id := range ids {
		if r, ok := s.requests[id]; ok {
			r.Status = status
			r.PaidAt = paidAt
		}
	}
	return nil
}

func (s *stubRequestRepo) UpdateSettlementTransactionID(_ context.Context, ids []uint64, transactionID uint) error {
	if s.linkedTxIDs == nil {
		s.linkedTxIDs = map[uint64]uint{}
	}
	for _, id := range ids {
		s.linkedTxIDs[id] = transactionID
	}
	return nil
}

type stubEmployeeRepo struct {
	domain.EmployeeRepository
}

func (s *stubEmployeeRepo) GetByID(context.Context, uint) (*domain.Employee, error) {
	return &domain.Employee{}, nil
}

type stubTransactionRepo struct {
	domain.TransactionRepository
	created []*domain.Transaction
}

func (s *stubTransactionRepo) Create(_ context.Context, txn *domain.Transaction) error {
	txn.ID = uint(len(s.created) + 1)
	s.created = append(s.created, txn)
	return nil
}

type stubLedgerRepo struct {
	domain.LedgerEntryRepository
	created [][]*domain.LedgerEntry
}

func (s *stubLedgerRepo) CreateTransaction(_ context.Context, entries []*domain.LedgerEntry) error {
	s.created = append(s.created, entries)
	return nil
}

// bankResultLegacyFile builds an Excel file in the legacy flat bank-result
// layout: data from row 3, transaction code in column F, status in column G,
// bank reference in column I.
func bankResultLegacyFile(t *testing.T, code, status, ref string) *excelize.File {
	t.Helper()
	f := excelize.NewFile()
	sheet := f.GetSheetList()[0]
	f.SetCellValue(sheet, "F3", code)
	f.SetCellValue(sheet, "G3", status)
	f.SetCellValue(sheet, "I3", ref)
	t.Cleanup(func() { _ = f.Close() })
	return f
}

func bankResultService(codeRepo *stubTransactionCodeRepo, reqRepo *stubRequestRepo, txRepo *stubTransactionRepo, ledgerRepo *stubLedgerRepo) *Service {
	return NewService(&Config{
		TransactionCodeRepo:       codeRepo,
		AdvancePaymentRequestRepo: reqRepo,
		EmployeeRepo:              &stubEmployeeRepo{},
		TransactionRepo:           txRepo,
		LedgerRepo:                ledgerRepo,
		GetPartnerCompany:         func(context.Context) string { return "VFIC Manpower" },
	}, slog.Default())
}

// Re-uploading a fully processed bank result file must be a no-op: no second
// consolidated transaction, no duplicate ledger entries, no status rewrite.
// This is the regression for duplicate Sổ cái records from repeated uploads.
func TestProcessBankResult_ReuploadSameFileDoesNotDuplicate(t *testing.T) {
	reqRepo := &stubRequestRepo{requests: map[uint64]*domain.AdvancePaymentRequest{
		7: {ID: 7, NetAmount: 1000000, Fee: 45000, Status: domain.AdvancePaymentStatusPending},
	}}
	codeRepo := &stubTransactionCodeRepo{byCode: map[string]*domain.TransactionCode{
		"TX1": {Code: "TX1", Data: []byte(`{"flex_pay":{"request_ids":[7]}}`)},
	}}
	txRepo := &stubTransactionRepo{}
	ledgerRepo := &stubLedgerRepo{}
	svc := bankResultService(codeRepo, reqRepo, txRepo, ledgerRepo)

	first, err := svc.ProcessBankResult(context.Background(), bankResultLegacyFile(t, "TX1", "SUCCESS", "REF1"))
	if err != nil {
		t.Fatalf("first upload: %v", err)
	}
	if first.CompletedTxn != 1 {
		t.Fatalf("first upload completed %d rows, want 1", first.CompletedTxn)
	}
	if len(txRepo.created) != 1 || txRepo.created[0].Amount != 1045000 {
		t.Fatalf("first upload created %#v, want one 1045000 transaction", txRepo.created)
	}
	if len(ledgerRepo.created) != 1 {
		t.Fatalf("first upload wrote ledger entries %d times, want 1", len(ledgerRepo.created))
	}

	second, err := svc.ProcessBankResult(context.Background(), bankResultLegacyFile(t, "TX1", "SUCCESS", "REF1"))
	if err != nil {
		t.Fatalf("second upload: %v", err)
	}
	if second.CompletedTxn != 1 {
		t.Fatalf("second upload completed %d rows, want 1 (the row is still reported)", second.CompletedTxn)
	}
	if len(txRepo.created) != 1 {
		t.Fatalf("re-upload created %d transactions, want 1 (no duplicate records)", len(txRepo.created))
	}
	if len(ledgerRepo.created) != 1 {
		t.Fatalf("re-upload wrote ledger entries %d times, want 1", len(ledgerRepo.created))
	}
	if reqRepo.batchCalls != 1 {
		t.Fatalf("re-upload rewrote request status %d times, want 1 total call", reqRepo.batchCalls)
	}
	if reqRepo.requests[7].Status != domain.AdvancePaymentStatusCompleted {
		t.Fatalf("request status = %s, want COMPLETED", reqRepo.requests[7].Status)
	}
	if reqRepo.linkedTxIDs[7] != 1 {
		t.Fatalf("request 7 linked to transaction %v, want 1", reqRepo.linkedTxIDs[7])
	}
}

// A re-upload may carry genuinely new rows (or a row for a still-pending
// request). Only requests that actually transition to COMPLETED may be
// counted into the consolidated transaction; already-completed ones keep
// their original settlement link.
func TestProcessBankResult_MixedReuploadCountsOnlyNewCompletions(t *testing.T) {
	reqRepo := &stubRequestRepo{requests: map[uint64]*domain.AdvancePaymentRequest{
		7: {ID: 7, NetAmount: 1000000, Fee: 0, Status: domain.AdvancePaymentStatusCompleted},
		8: {ID: 8, NetAmount: 500000, Fee: 0, Status: domain.AdvancePaymentStatusPending},
	}}
	codeRepo := &stubTransactionCodeRepo{byCode: map[string]*domain.TransactionCode{
		"TX1": {Code: "TX1", Data: []byte(`{"flex_pay":{"request_ids":[7,8]}}`)},
	}}
	txRepo := &stubTransactionRepo{}
	ledgerRepo := &stubLedgerRepo{}
	svc := bankResultService(codeRepo, reqRepo, txRepo, ledgerRepo)

	if _, err := svc.ProcessBankResult(context.Background(), bankResultLegacyFile(t, "TX1", "SUCCESS", "REF1")); err != nil {
		t.Fatalf("upload: %v", err)
	}
	if len(txRepo.created) != 1 {
		t.Fatalf("created %d transactions, want 1", len(txRepo.created))
	}
	if got := txRepo.created[0].Amount; got != 500000 {
		t.Fatalf("transaction amount = %d, want 500000 (only the new completion)", got)
	}
	if reqRepo.linkedTxIDs[7] != 0 || reqRepo.linkedTxIDs[8] != 1 {
		t.Fatalf("links = %#v, want only request 8 linked to the new transaction", reqRepo.linkedTxIDs)
	}
}
