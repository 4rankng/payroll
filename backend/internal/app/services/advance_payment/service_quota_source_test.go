package advance_payment

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"api-server/internal/domain"
	"api-server/internal/pkg/clock"
)

// Quota provenance must not gate a request: whatever funded max_adv_amount,
// remaining budget is the gate — for employees with the self check-in service
// on and off alike.
func TestCreateRequestServesCheckInFundedQuota(t *testing.T) {
	setQuotaSourceClock(t, time.Date(2026, 11, 5, 9, 0, 0, 0, clock.DefaultLocation))

	requestRepo := &hybridCreateRequestRepo{}
	svc := NewService(&Config{
		AdvancePaymentRepo: &hybridCreateAdvanceRepo{
			byMonth: map[string][]*domain.AdvancePayment{
				// October quota banked from check-in/out earnings: Salary > 0
				// while the employee was on self check-in (since disabled).
				"2026-10": {{ID: 1, ProjectID: 5, MaxAdvAmount: 9_721_000, Salary: 13_887_142}},
			},
		},
		AdvancePaymentRequestRepo: requestRepo,
		ProjectEmployeeRepo: &hybridCreateProjectEmployeeRepo{
			assignments: []*domain.ProjectEmployee{
				{
					EmployeeID:            99,
					ProjectID:             5,
					PaymentSchedule:       string(domain.PaymentScheduleFlexible),
					AdvanceRequestEnabled: true, // CheckInEnabled stays false
				},
			},
		},
		FeeResolver: &hybridStubFeeResolver{},
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	if _, err := svc.CreateRequest(context.Background(), 99, 5_185_000, "2026-10"); err != nil {
		t.Fatalf("expected check-in-funded quota to back a regular request, got: %v", err)
	}
	if len(requestRepo.created) != 1 {
		t.Fatalf("expected exactly one request created, got %d", len(requestRepo.created))
	}
}

// Employees with the service still on draw on the same quota: the regular
// endpoint serves whatever the period holds, remaining budget is the gate.
func TestCreateRequestServesCheckInFundedQuotaForCheckInEmployee(t *testing.T) {
	setQuotaSourceClock(t, time.Date(2026, 11, 5, 9, 0, 0, 0, clock.DefaultLocation))

	requestRepo := &hybridCreateRequestRepo{}
	svc := NewService(&Config{
		AdvancePaymentRepo: &hybridCreateAdvanceRepo{
			byMonth: map[string][]*domain.AdvancePayment{
				"2026-10": {{ID: 1, ProjectID: 5, MaxAdvAmount: 9_721_000, Salary: 13_887_142}},
			},
		},
		AdvancePaymentRequestRepo: requestRepo,
		ProjectEmployeeRepo: &hybridCreateProjectEmployeeRepo{
			assignments: []*domain.ProjectEmployee{
				{
					EmployeeID:            99,
					ProjectID:             5,
					PaymentSchedule:       string(domain.PaymentScheduleFlexible),
					CheckInEnabled:        true,
					AdvanceRequestEnabled: true,
				},
			},
		},
		FeeResolver: &hybridStubFeeResolver{},
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	if _, err := svc.CreateRequest(context.Background(), 99, 500_000, "2026-10"); err != nil {
		t.Fatalf("expected check-in-funded quota to back a regular request, got: %v", err)
	}
	if len(requestRepo.created) != 1 {
		t.Fatalf("expected exactly one request created, got %d", len(requestRepo.created))
	}
}

func TestGetEmployeeAdvanceInfoServesCheckInFundedQuota(t *testing.T) {
	setQuotaSourceClock(t, time.Date(2026, 11, 5, 9, 0, 0, 0, clock.DefaultLocation))

	svc := NewService(&Config{
		AdvancePaymentRepo: &quotaSourceAdvanceRepo{
			months:     []string{"2026-10"},
			maxByMonth: map[string]uint64{"2026-10": 9_721_000},
			rowsByMonth: map[string][]*domain.AdvancePayment{
				"2026-10": {{ForMonth: "2026-10", MaxAdvAmount: 9_721_000, Salary: 13_887_142}},
			},
		},
		AdvancePaymentRequestRepo: &employeeInfoAdvanceRequestRepo{
			completedByMonth: map[string]uint64{"2026-10": 4_535_000},
		},
		ProjectEmployeeRepo: &employeeInfoProjectEmployeeRepo{
			assignments: []*domain.ProjectEmployee{
				{
					EmployeeID:            99,
					PaymentSchedule:       string(domain.PaymentScheduleFlexible),
					AdvanceRequestEnabled: true, // CheckInEnabled stays false
				},
			},
		},
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	info, err := svc.GetEmployeeAdvanceInfo(context.Background(), 99)
	if err != nil {
		t.Fatalf("GetEmployeeAdvanceInfo returned error: %v", err)
	}
	if !info.CanRequest {
		t.Fatalf("expected CanRequest=true against check-in-funded quota, got title=%q reason=%q", info.CanRequestTitle, info.CanRequestReason)
	}
	if got, want := info.RemainingAmount, uint64(5_186_000); got != want {
		t.Fatalf("RemainingAmount = %d, want %d", got, want)
	}
}

func TestGetEmployeeAdvanceInfoServesCheckInFundedQuotaForCheckInEmployee(t *testing.T) {
	setQuotaSourceClock(t, time.Date(2026, 11, 5, 9, 0, 0, 0, clock.DefaultLocation))

	svc := NewService(&Config{
		AdvancePaymentRepo: &quotaSourceAdvanceRepo{
			months:     []string{"2026-10"},
			maxByMonth: map[string]uint64{"2026-10": 9_721_000},
			rowsByMonth: map[string][]*domain.AdvancePayment{
				"2026-10": {{ForMonth: "2026-10", MaxAdvAmount: 9_721_000, Salary: 13_887_142}},
			},
		},
		AdvancePaymentRequestRepo: &employeeInfoAdvanceRequestRepo{
			completedByMonth: map[string]uint64{"2026-10": 4_535_000},
		},
		ProjectEmployeeRepo: &employeeInfoProjectEmployeeRepo{
			assignments: []*domain.ProjectEmployee{
				{
					EmployeeID:            99,
					PaymentSchedule:       string(domain.PaymentScheduleFlexible),
					CheckInEnabled:        true,
					AdvanceRequestEnabled: true,
				},
			},
		},
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	info, err := svc.GetEmployeeAdvanceInfo(context.Background(), 99)
	if err != nil {
		t.Fatalf("GetEmployeeAdvanceInfo returned error: %v", err)
	}
	if !info.CanRequest {
		t.Fatalf("expected CanRequest=true against check-in-funded quota, got title=%q reason=%q", info.CanRequestTitle, info.CanRequestReason)
	}
	if got, want := info.RemainingAmount, uint64(5_186_000); got != want {
		t.Fatalf("RemainingAmount = %d, want %d", got, want)
	}
}

func setQuotaSourceClock(t *testing.T, now time.Time) {
	t.Helper()
	clock.SetGlobal(clock.NewFake(now))
	t.Cleanup(func() { clock.SetGlobal(clock.New()) })
}

// quotaSourceAdvanceRepo backs the info path with rows whose provenance is
// check-in earnings (Salary > 0, no workbook stamp).
type quotaSourceAdvanceRepo struct {
	domain.AdvancePaymentRepository
	months      []string
	maxByMonth  map[string]uint64
	rowsByMonth map[string][]*domain.AdvancePayment
}

func (f *quotaSourceAdvanceRepo) SumMaxAdvByEmployeeMonth(_ context.Context, _ uint64, forMonth string) (uint64, error) {
	return f.maxByMonth[forMonth], nil
}

func (f *quotaSourceAdvanceRepo) GetByEmployeeAndMonth(_ context.Context, _ uint64, forMonth string) ([]*domain.AdvancePayment, error) {
	return f.rowsByMonth[forMonth], nil
}

func (f *quotaSourceAdvanceRepo) GetMonthsByEmployee(_ context.Context, _ uint64) ([]string, error) {
	return f.months, nil
}
