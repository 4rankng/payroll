package advance_payment

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/xuri/excelize/v2"

	"api-server/internal/app/services/employee"
	"api-server/internal/app/services/user"
	"api-server/internal/domain"
	"api-server/internal/pkg/clock"
	"api-server/internal/pkg/excelkit"
)
// TestDedupeAdvancePayments_LastWriteWins reproduces the flexible payroll
// template shape the ops team uses: the same employee can appear in multiple
// sheets within one workbook (e.g. "UL" then "UL (2)"), and the trailing
// occurrence holds the freshest amount. The deduper must collapse to one
// record per (project, employee) and keep the LAST value seen — otherwise
// BatchUpsert ends up issuing conflicting INSERTs for the same unique key
// and the order of resolution becomes implementation-defined.
func TestDedupeAdvancePayments_LastWriteWins(t *testing.T) {
	first := &domain.AdvancePayment{ProjectID: 58, EmployeeID: 638, ForMonth: "2026-04", UploadDate: "2026-04-15", MaxAdvAmount: 2460000}
	second := &domain.AdvancePayment{ProjectID: 58, EmployeeID: 638, ForMonth: "2026-04", UploadDate: "2026-04-15", MaxAdvAmount: 2580000}
	other := &domain.AdvancePayment{ProjectID: 58, EmployeeID: 444, ForMonth: "2026-04", UploadDate: "2026-04-15", MaxAdvAmount: 9060000}

	got := dedupeAdvancePayments([]*domain.AdvancePayment{first, second, other})

	if len(got) != 2 {
		t.Fatalf("expected 2 deduped records, got %d", len(got))
	}

	for _, ap := range got {
		if ap.EmployeeID == 638 && ap.MaxAdvAmount != 2580000 {
			t.Errorf("employee 638: expected last-write-wins amount 2580000, got %d", ap.MaxAdvAmount)
		}
		if ap.EmployeeID == 444 && ap.MaxAdvAmount != 9060000 {
			t.Errorf("employee 444: amount should be unchanged at 9060000, got %d", ap.MaxAdvAmount)
		}
	}
}

func TestDedupeAdvancePayments_PreservesOrder(t *testing.T) {
	a := &domain.AdvancePayment{ProjectID: 1, EmployeeID: 10, MaxAdvAmount: 100}
	b := &domain.AdvancePayment{ProjectID: 1, EmployeeID: 20, MaxAdvAmount: 200}
	c := &domain.AdvancePayment{ProjectID: 1, EmployeeID: 30, MaxAdvAmount: 300}

	got := dedupeAdvancePayments([]*domain.AdvancePayment{a, b, c})

	if len(got) != 3 {
		t.Fatalf("expected 3 records, got %d", len(got))
	}
	if got[0].EmployeeID != 10 || got[1].EmployeeID != 20 || got[2].EmployeeID != 30 {
		t.Errorf("expected order [10,20,30], got [%d,%d,%d]", got[0].EmployeeID, got[1].EmployeeID, got[2].EmployeeID)
	}
}

func TestDedupeAdvancePayments_Empty(t *testing.T) {
	if got := dedupeAdvancePayments(nil); len(got) != 0 {
		t.Errorf("expected empty slice for nil input, got %d", len(got))
	}
	if got := dedupeAdvancePayments([]*domain.AdvancePayment{}); len(got) != 0 {
		t.Errorf("expected empty slice for empty input, got %d", len(got))
	}
}

// TestDedupeAdvancePayments_DifferentProjectsSameEmployee verifies that the
// dedup key is (project, employee) — the same employee assigned to two
// projects gets two separate records, not one.
func TestDedupeAdvancePayments_DifferentProjectsSameEmployee(t *testing.T) {
	p1 := &domain.AdvancePayment{ProjectID: 58, EmployeeID: 638, MaxAdvAmount: 100}
	p2 := &domain.AdvancePayment{ProjectID: 59, EmployeeID: 638, MaxAdvAmount: 200}

	got := dedupeAdvancePayments([]*domain.AdvancePayment{p1, p2})

	if len(got) != 2 {
		t.Fatalf("expected 2 records (different projects), got %d", len(got))
	}
}

func TestResolveUploadDate_PrefersAssetCreatedAtOverFrozenClock(t *testing.T) {
	fake := clock.NewAutoFake()
	clock.SetGlobal(fake)
	t.Cleanup(func() {
		clock.SetGlobal(clock.New())
	})

	fake.Set(time.Date(2026, 6, 6, 9, 0, 0, 0, clock.DefaultLocation))

	uploadedAt := time.Date(2026, 6, 20, 17, 37, 28, 0, time.FixedZone("+08", 8*60*60))

	got := resolveUploadDate(uploadedAt)
	if got != "2026-06-20" {
		t.Fatalf("expected upload date 2026-06-20 from asset created_at, got %s", got)
	}
}

func TestResolveUploadDate_FallsBackToBusinessClockWhenAssetTimestampMissing(t *testing.T) {
	fake := clock.NewAutoFake()
	clock.SetGlobal(fake)
	t.Cleanup(func() {
		clock.SetGlobal(clock.New())
	})

	fake.Set(time.Date(2026, 6, 6, 9, 0, 0, 0, clock.DefaultLocation))

	got := resolveUploadDate(time.Time{})
	if got != "2026-06-06" {
		t.Fatalf("expected fallback upload date 2026-06-06, got %s", got)
	}
}

func TestShouldNotifyFlexPayZNS_OnlyForRequestableFlexibleEmployees(t *testing.T) {
	eligible := &domain.ProjectEmployee{PaymentSchedule: string(domain.PaymentScheduleFlexible)}
	weekly := &domain.ProjectEmployee{PaymentSchedule: string(domain.PaymentScheduleWeekly)}

	tests := []struct {
		name       string
		amount     uint64
		mobile     string
		assignment *domain.ProjectEmployee
		want       bool
	}{
		{name: "eligible flexible employee", amount: 1_000_000, mobile: "0366178061", assignment: eligible, want: true},
		{name: "non-flexible employee", amount: 1_000_000, mobile: "0366178061", assignment: weekly},
		{name: "missing mobile", amount: 1_000_000, assignment: eligible},
		{name: "zero amount", mobile: "0366178061", assignment: eligible},
		{name: "missing assignment", amount: 1_000_000, mobile: "0366178061"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := shouldNotifyFlexPayZNS(tt.amount, tt.mobile, tt.assignment)
			if got != tt.want {
				t.Fatalf("shouldNotifyFlexPayZNS() = %v, want %v", got, tt.want)
			}
		})
	}
}

// TestImportFlexPayFile_RegistersCheckInEnabledEmployeeQuota pins that the
// workbook registers every flexible-pay employee's quota — a self-check-in
// employee's rows included; quota provenance does not gate the import.
func TestImportFlexPayFile_RegistersCheckInEnabledEmployeeQuota(t *testing.T) {
	project := &domain.Project{ID: 10, Code: "PROJ1"}
	userID := uint(77)
	// Bank tuple and mobile match the workbook rows so the import performs no
	// employee update and no bank-verifier call.
	normalEmp := &domain.Employee{
		ID: 1, Fullname: "NGUYEN VAN A", CCCD: "012345678901",
		Mobile: "0912345678", BankAccountNumber: "0123456789",
		BankAccountName: "NGUYEN VAN A", UserID: &userID,
	}
	checkInEmp := &domain.Employee{
		ID: 2, Fullname: "TRAN VAN B", CCCD: "098765432109",
		Mobile: "0987654321", BankAccountNumber: "0987654321",
		BankAccountName: "TRAN VAN B", UserID: &userID,
	}

	employeeRepo := &flexpayImportEmployeeRepo{
		byCCCD: map[string]*domain.Employee{
			normalEmp.CCCD:  normalEmp,
			checkInEmp.CCCD: checkInEmp,
		},
	}
	projectRepo := &flexpayImportProjectRepo{byCode: map[string]*domain.Project{"PROJ1": project}}
	projectEmployeeRepo := &flexpayImportProjectEmployeeRepo{
		byProjectEmployee: map[string]*domain.ProjectEmployee{
			fmt.Sprintf("%d:%d", project.ID, normalEmp.ID): {
				ProjectID: project.ID, EmployeeID: normalEmp.ID,
				PaymentSchedule: string(domain.PaymentScheduleFlexible),
			},
			fmt.Sprintf("%d:%d", project.ID, checkInEmp.ID): {
				ProjectID: project.ID, EmployeeID: checkInEmp.ID,
				PaymentSchedule: string(domain.PaymentScheduleFlexible),
				CheckInEnabled:  true,
			},
		},
	}
	advanceRepo := &flexpayImportAdvanceRepo{}

	empService := employee.NewEmployeeService(&employee.Config{
		EmployeeRepo:  employeeRepo,
		TimesheetRepo: &flexpayImportTimesheetRepo{},
	})

	svc := NewService(&Config{
		AdvancePaymentRepo:  advanceRepo,
		EmployeeRepo:        employeeRepo,
		ProjectRepo:         projectRepo,
		ProjectEmployeeRepo: projectEmployeeRepo,
		EmployeeService:     empService,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	file := excelize.NewFile()
	_ = file.SetSheetName("Sheet1", "UL")
	_ = file.SetCellValue("UL", "B1", "Mã nhân viên")

	rows := [][]string{
		{"", "012345678901", "PROJ1", "phổ thông", "0912345678", "NGUYEN VAN A", "NGUYEN VAN A", "0123456789", "", "2000000"},
		{"", "098765432109", "PROJ1", "phổ thông", "0987654321", "TRAN VAN B", "TRAN VAN B", "0987654321", "", "3000000"},
	}
	for i, row := range rows {
		for col, val := range row {
			cell, _ := excelize.CoordinatesToCellName(col+1, i+2)
			_ = file.SetCellValue("UL", cell, val)
		}
	}

	uploadedAt := time.Date(2026, 9, 28, 10, 0, 0, 0, time.UTC)
	result, err := svc.ImportFlexPayFile(context.Background(), file, "2026-09", 55, 1, uploadedAt, nil)
	if err != nil {
		t.Fatalf("ImportFlexPayFile returned error: %v", err)
	}

	if result.TotalRows != 2 {
		t.Fatalf("TotalRows = %d, want 2", result.TotalRows)
	}
	upserted := advanceRepo.upserted
	if len(upserted) != 2 {
		t.Fatalf("expected exactly 2 quota rows in BatchUpsert, got %d (%+v)", len(upserted), upserted)
	}
	amounts := map[uint]uint64{}
	for _, ap := range upserted {
		amounts[ap.EmployeeID] = ap.MaxAdvAmount
		if ap.ForMonth != "2026-09" || ap.UploadDate != "2026-09-28" {
			t.Fatalf("ForMonth/UploadDate = %s/%s, want 2026-09/2026-09-28", ap.ForMonth, ap.UploadDate)
		}
	}
	if amounts[normalEmp.ID] != 2_000_000 {
		t.Fatalf("employee 1 MaxAdvAmount = %d, want 2000000", amounts[normalEmp.ID])
	}
	if amounts[checkInEmp.ID] != 3_000_000 {
		t.Fatalf("self-check-in employee 2 MaxAdvAmount = %d, want 3000000", amounts[checkInEmp.ID])
	}
	if result.AdvancePaymentsCreated != 2 {
		t.Fatalf("AdvancePaymentsCreated = %d, want 2", result.AdvancePaymentsCreated)
	}
}

type flexpayImportEmployeeRepo struct {
	domain.EmployeeRepository
	byCCCD map[string]*domain.Employee
}

func (f *flexpayImportEmployeeRepo) GetByCCCD(_ context.Context, cccd string) (*domain.Employee, error) {
	if emp, ok := f.byCCCD[cccd]; ok {
		return emp, nil
	}
	return nil, domain.NewNotFoundError("nhân viên")
}

type flexpayImportProjectRepo struct {
	domain.ProjectRepository
	byCode map[string]*domain.Project
}

func (f *flexpayImportProjectRepo) GetByCode(_ context.Context, code string) (*domain.Project, error) {
	if p, ok := f.byCode[code]; ok {
		return p, nil
	}
	return nil, domain.NewNotFoundError("dự án")
}

type flexpayImportProjectEmployeeRepo struct {
	domain.ProjectEmployeeRepository
	byProjectEmployee map[string]*domain.ProjectEmployee
}

func (f *flexpayImportProjectEmployeeRepo) GetActiveAssignmentByProjectAndEmployee(_ context.Context, projectID, employeeID uint) (*domain.ProjectEmployee, error) {
	if pe, ok := f.byProjectEmployee[fmt.Sprintf("%d:%d", projectID, employeeID)]; ok {
		return pe, nil
	}
	return nil, domain.NewNotFoundError("phân công")
}

type flexpayImportAdvanceRepo struct {
	domain.AdvancePaymentRepository
	upserted []*domain.AdvancePayment
	// byEmployeeMonth seeds quota rows the import used to consult for quota
	// provenance; the period tests seed banked check-in earnings with it.
	byEmployeeMonth map[string][]*domain.AdvancePayment
	reads           int
}

func (f *flexpayImportAdvanceRepo) GetByEmployeeAndMonth(_ context.Context, employeeID uint64, forMonth string) ([]*domain.AdvancePayment, error) {
	f.reads++
	return f.byEmployeeMonth[fmt.Sprintf("%d:%s", employeeID, forMonth)], nil
}

func (f *flexpayImportAdvanceRepo) BatchUpsert(_ context.Context, aps []*domain.AdvancePayment) error {
	f.upserted = append(f.upserted, aps...)
	return nil
}

type flexpayImportTimesheetRepo struct {
	domain.TimesheetRepository
}

func (f *flexpayImportTimesheetRepo) GetLatestTimesheetDateByEmployeeID(_ context.Context, _ uint) (*time.Time, error) {
	return nil, nil
}

func TestImportFlexPayFile_SkipsHiddenAndFormattedEmptyRowsAndReportsRealErrors(t *testing.T) {
	project := &domain.Project{ID: 10, Code: "LGD"}
	userID := uint(77)
	existingEmp := &domain.Employee{
		ID: 1, Fullname: "Lê Thị Sáng", CCCD: "045307003260",
		Mobile: "0762687101", BankAccountNumber: "1762687101",
		BankAccountName: "Lê Thị Sáng", UserID: &userID,
	}

	employeeRepo := &flexpayImportEmployeeRepo{
		byCCCD: map[string]*domain.Employee{existingEmp.CCCD: existingEmp},
	}
	projectRepo := &flexpayImportProjectRepo{byCode: map[string]*domain.Project{"LGD": project}}
	projectEmployeeRepo := &flexpayImportProjectEmployeeRepo{
		byProjectEmployee: map[string]*domain.ProjectEmployee{
			fmt.Sprintf("%d:%d", project.ID, existingEmp.ID): {
				ProjectID: project.ID, EmployeeID: existingEmp.ID,
				PaymentSchedule: string(domain.PaymentScheduleFlexible),
			},
		},
	}
	advanceRepo := &flexpayImportAdvanceRepo{}
	empService := employee.NewEmployeeService(&employee.Config{
		EmployeeRepo:  employeeRepo,
		TimesheetRepo: &flexpayImportTimesheetRepo{},
	})
	svc := NewService(&Config{
		AdvancePaymentRepo:  advanceRepo,
		EmployeeRepo:        employeeRepo,
		ProjectRepo:         projectRepo,
		ProjectEmployeeRepo: projectEmployeeRepo,
		EmployeeService:     empService,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	f := excelize.NewFile()
	defer func() { _ = f.Close() }()
	_ = f.SetSheetName("Sheet1", "UL")

	headers := []string{
		"STT", "*Mã nhân viên được cấp bởi công ty", "Bộ phận làm việc", "Chức vụ công việc",
		"Trường hợp công ty có nhiều chi nhánh hoặc công ty con cần cung cấp thêm chi nhánh",
		"Số điện thoại NLD cung cấp cho công ty", "Họ và tên trên hợp đồng lao động",
		"Tài khoản nhận lương", "Số tài khoản nhận lương", "Ngân hàng nhận lương",
		"Mức thu nhập tích lũy tạm tính tới thời điểm hiện tại",
	}
	for c, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(c+1, 1)
		_ = f.SetCellValue("UL", cell, h)
	}

	// Row 2: hidden row (must be skipped completely, NOT imported, NOT an error).
	row2 := []string{"1", "099999999999", "LGD", "NV", "Hải Phòng", "0900000001", "Người Bị Ẩn", "Người Bị Ẩn", "1111111111", "", "9999999"}
	// Row 3: formatted-empty row (accounting spaces in I and K).
	row3 := []string{"", "", "", "", "", "", "", "", "  ", "", "  "}
	// Row 4: STT-only empty template row.
	row4 := []string{"4", "", "", "", "", "", "", "", "", "", ""}
	// Row 5: valid LGD row AFTER hidden & empty rows.
	row5 := []string{"2", "045307003260", "LGD", "Nhân viên sản xuất", "Hải Phòng", "0762687101", "Lê Thị Sáng", "Lê Thị Sáng", " 1762687101 ", "", " 1,500,000 ₫ "}
	// Row 6: real error row — non-empty row with invalid amount.
	row6 := []string{"3", "045307003260", "LGD", "Nhân viên sản xuất", "Hải Phòng", "0762687101", "Lê Thị Sáng", "Lê Thị Sáng", "1762687101", "", "khong-hop-le"}
	// Row 7: real error row — non-empty row missing CCCD.
	row7 := []string{"4", "", "LGD", "Nhân viên sản xuất", "Hải Phòng", "0762687102", "Thiếu CCCD", "Thiếu CCCD", "1762687102", "", "500000"}
	// Row 8: trailing formatted-empty row.
	row8 := []string{"", "", "", "", "", "", "", "", "  ", "", "  "}

	for rIdx, row := range [][]string{row2, row3, row4, row5, row6, row7, row8} {
		for c, val := range row {
			cell, _ := excelize.CoordinatesToCellName(c+1, rIdx+2)
			_ = f.SetCellValue("UL", cell, val)
		}
	}
	if err := f.SetRowVisible("UL", 2, false); err != nil {
		t.Fatalf("SetRowVisible(2, false): %v", err)
	}

	res, err := svc.ImportFlexPayFile(context.Background(), f, "2026-12", 55, 1, time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC), nil)
	if err != nil {
		t.Fatalf("ImportFlexPayFile returned error: %v", err)
	}

	if res.TotalRows != 3 {
		t.Fatalf("TotalRows = %d, want 3 (only visible non-empty rows 5, 6, 7)", res.TotalRows)
	}
	if res.AdvancePaymentsCreated != 1 || len(advanceRepo.upserted) != 1 {
		t.Fatalf("AdvancePaymentsCreated = %d (upserted=%d), want 1", res.AdvancePaymentsCreated, len(advanceRepo.upserted))
	}
	if advanceRepo.upserted[0].MaxAdvAmount != 1_500_000 {
		t.Fatalf("MaxAdvAmount = %d, want 1500000", advanceRepo.upserted[0].MaxAdvAmount)
	}
	if res.ErrorCount != 2 || len(res.Errors) != 2 {
		t.Fatalf("Errors = %+v (count=%d), want 2 errors for rows 6 and 7", res.Errors, res.ErrorCount)
	}
	if res.Errors[0].RowNumber != 6 || !strings.Contains(res.Errors[0].Message, "Hạn mức ứng không hợp lệ") {
		t.Fatalf("Errors[0] = %+v, want row 6 invalid amount", res.Errors[0])
	}
	if res.Errors[1].RowNumber != 7 || !strings.Contains(res.Errors[1].Message, "Thiếu mã nhân viên") {
		t.Fatalf("Errors[1] = %+v, want row 7 missing CCCD", res.Errors[1])
	}
}

func TestImportFlexPayFile_AllHiddenOrEmptyReturnsError(t *testing.T) {
	svc := NewService(&Config{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	f := excelize.NewFile()
	defer func() { _ = f.Close() }()
	_ = f.SetSheetName("Sheet1", "UL")
	_ = f.SetCellValue("UL", "B1", "Mã nhân viên")
	_ = f.SetCellValue("UL", "B2", "045307003260")
	_ = f.SetRowVisible("UL", 2, false)
	_ = f.SetCellValue("UL", "I3", "  ")

	if _, err := svc.ImportFlexPayFile(context.Background(), f, "2026-12", 1, 1, time.Now(), nil); err == nil {
		t.Fatal("expected error when every row is hidden or blank")
	}
}

func TestImportFlexPayFile_LGDFixtures(t *testing.T) {
	cases := []struct {
		path         string
		wantRows     int
		wantCCCD     string
		wantAmount   uint64
		checkSingle  bool
	}{
		{
			path:        "/tmp/lgd-batch1b.xlsx",
			wantRows:    1,
			wantCCCD:    "045307003260",
			wantAmount:  1_500_000,
			checkSingle: true,
		},
		{
			path:     "/tmp/lgd-0512.xlsx",
			wantRows: 219,
		},
	}

	for _, tc := range cases {
		t.Run(tc.path, func(t *testing.T) {
			rawBytes, err := os.ReadFile(tc.path)
			if err != nil {
				t.Skipf("fixture %s not present: %v", tc.path, err)
			}
			xf, err := excelkit.OpenReader(bytes.NewReader(rawBytes))
			if err != nil {
				t.Fatalf("excelkit.OpenReader(%s): %v", tc.path, err)
			}
			defer func() { _ = xf.Close() }()

			empRepo := &fixtureEmployeeRepo{byCCCD: map[string]*domain.Employee{}}
			projRepo := &fixtureProjectRepo{byCode: map[string]*domain.Project{}}
			peRepo := &fixtureProjectEmployeeRepo{byKey: map[string]*domain.ProjectEmployee{}}
			advRepo := &flexpayImportAdvanceRepo{}
			userRepo := &fixtureUserRepo{}
			bankRepo := &fixtureBankRepo{}
			evBus := &fixtureEventBus{}
			userSvc := user.NewUserService(userRepo, nil, evBus, "test-secret", "test-salt", nil)
			empSvc := employee.NewEmployeeService(&employee.Config{
				EmployeeRepo:       empRepo,
				UserRepo:           userRepo,
				UserService:        userSvc,
				BankRepo:           bankRepo,
				TimesheetRepo:      &flexpayImportTimesheetRepo{},
				TransactionManager: &fixtureTxMgr{},
				Events:             evBus,
			})

			svc := NewService(&Config{
				AdvancePaymentRepo:  advRepo,
				EmployeeRepo:        empRepo,
				ProjectRepo:         projRepo,
				ProjectEmployeeRepo: peRepo,
				EmployeeService:     empSvc,
			}, slog.New(slog.NewTextHandler(io.Discard, nil)))

			res, err := svc.ImportFlexPayFile(context.Background(), xf, "2026-12", 99, 1, time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC), nil)
			if err != nil {
				t.Fatalf("ImportFlexPayFile(%s): %v", tc.path, err)
			}
			if res.ErrorCount != 0 || len(res.Errors) != 0 {
				t.Fatalf("unexpected row errors: %+v", res.Errors)
			}
			if res.TotalRows != tc.wantRows {
				t.Fatalf("TotalRows = %d, want %d", res.TotalRows, tc.wantRows)
			}
			if res.EmployeesCreated != tc.wantRows {
				t.Fatalf("EmployeesCreated = %d, want %d", res.EmployeesCreated, tc.wantRows)
			}
			if res.AdvancePaymentsCreated != tc.wantRows || len(advRepo.upserted) != tc.wantRows {
				t.Fatalf("AdvancePaymentsCreated = %d (upserted=%d), want %d", res.AdvancePaymentsCreated, len(advRepo.upserted), tc.wantRows)
			}
			if tc.checkSingle {
				emp, ok := empRepo.byCCCD[tc.wantCCCD]
				if !ok {
					t.Fatalf("employee %s not created (leading 0 preserved?)", tc.wantCCCD)
				}
				if emp.CCCD != tc.wantCCCD || emp.BankAccountNumber != "1762687101" || emp.Mobile != "0762687101" {
					t.Fatalf("unexpected employee fields: %+v", emp)
				}
				if advRepo.upserted[0].MaxAdvAmount != tc.wantAmount {
					t.Fatalf("MaxAdvAmount = %d, want %d", advRepo.upserted[0].MaxAdvAmount, tc.wantAmount)
				}
			}
		})
	}
}

func TestImportFlexPayFile_DuplicateMobileDoesNotBlockEmployeeOrAdvanceLimit(t *testing.T) {
	existingUserID := uint(1)
	existingHolder := &domain.Employee{
		ID:       8,
		Fullname: "Hồ Văn Thanh",
		CCCD:     "045205007226",
		Mobile:   "0762687101",
		UserID:   &existingUserID,
	}
	existingTargetUserID := uint(2)
	existingTarget := &domain.Employee{
		ID:                9,
		Fullname:          "Nguyễn Văn C",
		CCCD:              "045205009999",
		Mobile:            "0901234567",
		BankAccountNumber: "99998888",
		BankAccountName:   "Nguyễn Văn C",
		UserID:            &existingTargetUserID,
	}

	empRepo := &fixtureEmployeeRepo{
		byCCCD: map[string]*domain.Employee{
			existingHolder.CCCD: existingHolder,
			existingTarget.CCCD: existingTarget,
		},
		nextID: 10,
	}
	projRepo := &fixtureProjectRepo{byCode: map[string]*domain.Project{}}
	peRepo := &fixtureProjectEmployeeRepo{byKey: map[string]*domain.ProjectEmployee{}}
	advRepo := &flexpayImportAdvanceRepo{}
	userRepo := &fixtureUserRepo{nextID: 10}
	bankRepo := &fixtureBankRepo{}
	evBus := &fixtureEventBus{}
	userSvc := user.NewUserService(userRepo, nil, evBus, "test-secret", "test-salt", nil)
	empSvc := employee.NewEmployeeService(&employee.Config{
		EmployeeRepo:       empRepo,
		UserRepo:           userRepo,
		UserService:        userSvc,
		BankRepo:           bankRepo,
		TimesheetRepo:      &flexpayImportTimesheetRepo{},
		TransactionManager: &fixtureTxMgr{},
		Events:             evBus,
	})

	svc := NewService(&Config{
		AdvancePaymentRepo:  advRepo,
		EmployeeRepo:        empRepo,
		ProjectRepo:         projRepo,
		ProjectEmployeeRepo: peRepo,
		EmployeeService:     empSvc,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	f := excelize.NewFile()
	defer func() { _ = f.Close() }()
	_ = f.SetSheetName("Sheet1", "UL")
	headers := []string{"STT", "CCCD", "Dự án", "Vị trí", "Chi nhánh", "SĐT", "Họ tên", "Tên TK", "STK", "Ngân hàng", "Hạn mức"}
	for c, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(c+1, 1)
		_ = f.SetCellValue("UL", cell, h)
	}
	rows := [][]string{
		// New employee whose mobile collides with existingHolder ("0762687101")
		{"1", "045307003260", "LGD", "Nhân viên sản xuất", "Hải Phòng", "0762687101", "Lê Thị Sáng", "Lê Thị Sáng", "1762687101", "MB", "1500000"},
		// Existing employee whose workbook row carries existingHolder's mobile
		{"2", "045205009999", "LGD", "Nhân viên sản xuất", "Hải Phòng", "0762687101", "Nguyễn Văn C", "Nguyễn Văn C", "99998888", "MB", "2000000"},
	}
	for r, row := range rows {
		for c, v := range row {
			cell, _ := excelize.CoordinatesToCellName(c+1, r+2)
			_ = f.SetCellValue("UL", cell, v)
		}
	}

	res, err := svc.ImportFlexPayFile(context.Background(), f, "2026-12", 101, 1, time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC), nil)
	if err != nil {
		t.Fatalf("ImportFlexPayFile: %v", err)
	}
	if res.ErrorCount != 0 || len(res.Errors) != 0 {
		t.Fatalf("unexpected row errors: %+v", res.Errors)
	}
	if res.EmployeesCreated != 1 || res.EmployeesSkipped != 1 {
		t.Fatalf("employees created=%d skipped=%d, want 1 and 1", res.EmployeesCreated, res.EmployeesSkipped)
	}
	if res.AdvancePaymentsCreated != 2 || len(advRepo.upserted) != 2 {
		t.Fatalf("AdvancePaymentsCreated=%d upserted=%d, want 2", res.AdvancePaymentsCreated, len(advRepo.upserted))
	}
	newEmp := empRepo.byCCCD["045307003260"]
	if newEmp == nil {
		t.Fatal("expected new employee 045307003260 to be created")
	}
	if newEmp.Mobile != "" {
		t.Fatalf("new employee mobile = %q, want empty when workbook phone belongs to another employee", newEmp.Mobile)
	}
	if existingTarget.Mobile != "0901234567" {
		t.Fatalf("existing employee mobile = %q, want original 0901234567 preserved", existingTarget.Mobile)
	}
	// ZNS must target only existingTarget's own phone, never existingHolder's colliding phone.
	if len(res.EmployeeZNSData) != 1 || res.EmployeeZNSData[0].Mobile != "0901234567" {
		t.Fatalf("EmployeeZNSData = %+v, want only existingTarget with 0901234567", res.EmployeeZNSData)
	}
}

type fixtureEventBus struct{ domain.EventBus }

func (e *fixtureEventBus) Publish(_ context.Context, _ ...domain.DomainEvent) error { return nil }

type fixtureBankRepo struct{ domain.BankRepository }

func (r *fixtureBankRepo) SearchByBranchName(_ context.Context, name string, _ int) ([]*domain.Bank, error) {
	return []*domain.Bank{{ID: 15, BranchName: name}}, nil
}
func (r *fixtureBankRepo) GetByID(_ context.Context, id uint) (*domain.Bank, error) {
	return &domain.Bank{ID: id, BranchName: "MB"}, nil
}

type fixtureTxMgr struct{}

func (m *fixtureTxMgr) WithTransaction(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}
func (m *fixtureTxMgr) WithTransactionResult(ctx context.Context, fn func(context.Context) (any, error)) (any, error) {
	return fn(ctx)
}

type fixtureEmployeeRepo struct {
	domain.EmployeeRepository
	byCCCD map[string]*domain.Employee
	nextID uint
}

func (r *fixtureEmployeeRepo) GetByCCCD(_ context.Context, cccd string) (*domain.Employee, error) {
	if e, ok := r.byCCCD[cccd]; ok {
		return e, nil
	}
	return nil, domain.NewNotFoundError("nhân viên")
}
func (r *fixtureEmployeeRepo) ListByMobile(_ context.Context, mobile string) ([]*domain.Employee, error) {
	var out []*domain.Employee
	for _, e := range r.byCCCD {
		if e.Mobile == mobile && mobile != "" {
			out = append(out, e)
		}
	}
	return out, nil
}
func (r *fixtureEmployeeRepo) ExistsByCCCD(_ context.Context, cccd string) (bool, error) {
	_, ok := r.byCCCD[cccd]
	return ok, nil
}
func (r *fixtureEmployeeRepo) Create(_ context.Context, e *domain.Employee) error {
	r.nextID++
	e.ID = r.nextID
	r.byCCCD[e.CCCD] = e
	return nil
}
func (r *fixtureEmployeeRepo) Update(_ context.Context, e *domain.Employee) error {
	r.byCCCD[e.CCCD] = e
	return nil
}

type fixtureUserRepo struct {
	domain.UserRepository
	nextID uint
}

func (r *fixtureUserRepo) GetByID(_ context.Context, _ uint) (*domain.User, error) {
	return nil, domain.NewNotFoundError("user")
}
func (r *fixtureUserRepo) GetByUsername(_ context.Context, _ string) (*domain.User, error) {
	return nil, domain.NewNotFoundError("user")
}
func (r *fixtureUserRepo) ExistsByUsername(_ context.Context, _ string) (bool, error) {
	return false, nil
}
func (r *fixtureUserRepo) GetUsernamesByPrefix(_ context.Context, _ string) ([]string, error) {
	return nil, nil
}
func (r *fixtureUserRepo) Create(_ context.Context, u *domain.User) error {
	r.nextID++
	u.ID = r.nextID
	return nil
}

type fixtureProjectRepo struct {
	domain.ProjectRepository
	byCode map[string]*domain.Project
	nextID uint
}

func (r *fixtureProjectRepo) GetByCode(_ context.Context, code string) (*domain.Project, error) {
	if p, ok := r.byCode[code]; ok {
		return p, nil
	}
	return nil, domain.NewNotFoundError("dự án")
}
func (r *fixtureProjectRepo) Create(_ context.Context, p *domain.Project) error {
	r.nextID++
	p.ID = r.nextID
	r.byCode[p.Code] = p
	return nil
}

type fixtureProjectEmployeeRepo struct {
	domain.ProjectEmployeeRepository
	byKey  map[string]*domain.ProjectEmployee
	nextID uint
}

func (r *fixtureProjectEmployeeRepo) GetActiveAssignmentByProjectAndEmployee(_ context.Context, pid, eid uint) (*domain.ProjectEmployee, error) {
	if a, ok := r.byKey[fmt.Sprintf("%d:%d", pid, eid)]; ok {
		return a, nil
	}
	return nil, domain.NewNotFoundError("assignment")
}
func (r *fixtureProjectEmployeeRepo) Create(_ context.Context, a *domain.ProjectEmployee) error {
	r.nextID++
	a.ID = r.nextID
	r.byKey[fmt.Sprintf("%d:%d", a.ProjectID, a.EmployeeID)] = a
	return nil
}
