package advance_payment

import (
	"api-server/internal/app/dto"
	"api-server/internal/constants"
	"api-server/internal/domain"
	"api-server/internal/pkg/clock"
	"api-server/internal/pkg/excelkit"
	"api-server/internal/pkg/phone"
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/pkg/errors"
	"github.com/xuri/excelize/v2"
)

// ErrInvalidFlexPayWorkbook marks non-retryable workbook structure/content errors
// (missing sheets, missing required header, no visible data rows) so the worker
// does not burn Asynq retries flipping Redis status back to pending.
var ErrInvalidFlexPayWorkbook = errors.New("invalid flexpay workbook")

// dedupeAdvancePayments collapses multiple rows for the same (project, employee)
// down to a single record, keeping the LAST value seen. The flexible payroll
// template stores the freshest amounts in the trailing sheet (e.g. "UL (2)"
// supersedes "UL" within the same workbook), and within a sheet later rows
// supersede earlier ones. We collapse to one contribution per employee per
// upload event so that one upload = one top-up; if the workbook listed the
// same employee twice with different amounts we'd otherwise stack the file's
// own duplicates onto the employee's running ceiling.
func dedupeAdvancePayments(items []*domain.AdvancePayment) []*domain.AdvancePayment {
	if len(items) == 0 {
		return items
	}
	index := make(map[string]int, len(items))
	deduped := make([]*domain.AdvancePayment, 0, len(items))
	for _, ap := range items {
		key := fmt.Sprintf("%d:%d", ap.ProjectID, ap.EmployeeID)
		if pos, ok := index[key]; ok {
			deduped[pos] = ap
			continue
		}
		index[key] = len(deduped)
		deduped = append(deduped, ap)
	}
	return deduped
}

// isRowHidden reports whether the 1-based Excel row is hidden (manual hide or
// AutoFilter). Lookup errors default to visible so a malformed sheet attribute
// never silently drops data.
func isRowHidden(file *excelize.File, sheetName string, excelRow int) bool {
	if file == nil {
		return false
	}
	visible, err := file.GetRowVisible(sheetName, excelRow)
	return err == nil && !visible
}

// isDataRowEmpty reports whether a row carries no data past column A (STT).
// Blank rows and formatted-empty rows left behind after clearing/deleting rows
// in Excel (e.g. accounting-formatted spaces in I/K) return true so they are
// silently skipped instead of aborting the import or counting as errors.
func isDataRowEmpty(row []string) bool {
	for i := 1; i < len(row); i++ {
		if strings.TrimSpace(row[i]) != "" {
			return false
		}
	}
	return true
}

// detectColumnOffset examines the header and first few visible non-empty data
// rows to determine the column layout. Old format has no branch column (phone
// at index 4); new format has a branch/chi nhánh column at index 4 (non-numeric
// text like "Hải Phòng") which shifts all subsequent columns by 1.
//
// Returns 0 for old format, 1 for new format (with branch column).
func detectColumnOffset(file *excelize.File, sheetName string, rows [][]string) int {
	if len(rows) > 0 && len(rows[0]) > 4 {
		colEHeader := excelkit.NormalizeHeader(rows[0][4])
		if strings.Contains(colEHeader, "chi nhánh") || strings.Contains(colEHeader, "công ty con") {
			return 1
		}
	}

	checked := 0
	nonDigitCount := 0
	for i := 1; i < len(rows) && checked < 3; i++ {
		if isRowHidden(file, sheetName, i+1) || isDataRowEmpty(rows[i]) {
			continue
		}
		row := rows[i]
		checked++
		if len(row) <= 4 {
			continue
		}
		col4 := strings.TrimSpace(row[4])
		if col4 == "" {
			continue
		}
		// If column E contains mostly non-digit chars, it's a branch name
		digits := 0
		for _, r := range col4 {
			if unicode.IsDigit(r) {
				digits++
			}
		}
		if digits < len([]rune(col4))/2 {
			nonDigitCount++
		}
	}

	if nonDigitCount > 0 {
		return 1
	}
	return 0
}

// ImportFlexPayFile applies one upload of the flexible payroll template.
// One file = one round. Multiple rounds per period live as separate rows
// keyed on (employee, project, for_month, upload_date) where upload_date
// is the calendar DAY the file was uploaded — e.g. a late-April upload
// gets upload_date='2026-04-28', an early-May upload gets '2026-05-02'.
// The rounds sum at read time via SumMaxAdvByEmployeeMonth.
//
// The flexpay workbook has a "UL" sheet with the actual data for this
// upload, plus auxiliary sheets ("ds" = employee directory, "UL (2)" =
// historical reference copy from a prior round). Only "UL" feeds the
// import — the others are ignored.
func (s *Service) ImportFlexPayFile(ctx context.Context, file *excelize.File, forMonth string, assetID uint, createdBy uint, uploadedAt time.Time, progressCB ProgressCallback) (*dto.ImportFlexPayFileResult, error) {
	sheets := file.GetSheetList()
	if len(sheets) == 0 {
		return nil, fmt.Errorf("%w: file Excel không có sheet nào", ErrInvalidFlexPayWorkbook)
	}

	result := &dto.ImportFlexPayFileResult{
		ForMonth: forMonth,
	}

	// upload_date is the CALENDAR DAY of the upload, not the period the
	// data applies to. That's what makes two rounds for the same for_month
	// (even within the same calendar month, on different days) land in
	// different rows under the (employee, project, for_month, upload_date)
	// unique key — collapsing this to forMonth (as f3e8f33b did) was the
	// regression that caused the ghost-duplicates bug the user originally
	// reported.
	uploadDate := resolveUploadDate(uploadedAt)

	// Detect importable sheets by header structure. Any sheet whose column B
	// header contains "Mã nhân viên" is an importable data sheet — this covers
	// "UL", date-pattern sheets like "26.5", and any future naming convention.
	// Skip auxiliary sheets: "ds" (passwords, different columns), "UL (2)"
	// (prior round snapshot with different header).
	rowsBySheet := make(map[string][][]string, len(sheets))
	importSheets := make([]string, 0, len(sheets))
	for _, sheetName := range sheets {
		if visible, err := file.GetSheetVisible(sheetName); err == nil && !visible {
			continue
		}
		rows, err := file.GetRows(sheetName)
		if err != nil || len(rows) == 0 || len(rows[0]) < 2 {
			continue
		}
		colB := excelkit.NormalizeHeader(rows[0][1])
		if strings.Contains(colB, "mã nhân viên") || strings.Contains(colB, "cccd") || strings.Contains(colB, "cmnd") {
			importSheets = append(importSheets, sheetName)
			rowsBySheet[sheetName] = rows
		}
	}
	if len(importSheets) == 0 {
		return nil, fmt.Errorf("%w: không tìm thấy sheet bảng lương hợp lệ (cột B dòng tiêu đề phải chứa \"Mã nhân viên\" hoặc \"CCCD\")", ErrInvalidFlexPayWorkbook)
	}

	// Count visible non-empty rows across the import sheets for progress tracking.
	totalRows := 0
	for _, sheetName := range importSheets {
		for i := 1; i < len(rowsBySheet[sheetName]); i++ {
			if isRowHidden(file, sheetName, i+1) {
				continue
			}
			if !isDataRowEmpty(rowsBySheet[sheetName][i]) {
				totalRows++
			}
		}
	}
	if totalRows == 0 {
		return nil, fmt.Errorf("%w: file không có dòng dữ liệu nào để nhập (tất cả các dòng đều trống hoặc bị ẩn)", ErrInvalidFlexPayWorkbook)
	}

	if progressCB != nil {
		progressCB(totalRows, 0)
	}

	processedRows := 0
	var advancePayments []*domain.AdvancePayment
	// Collect eligible employees for salary ZNS notifications. The last row for
	// an assignment wins, matching the advance-payment import dedupe rule.
	var employeeZNSData []dto.EmployeeZNSData
	employeeZNSIndex := make(map[string]int)

	for _, sheetName := range importSheets {
		rows := rowsBySheet[sheetName]

		// Detect column layout from header or first visible data rows.
		// New: E(4)=Branch(text), F(5)=Phone, ..., J(9)=Bank, K(10)=Amount
		offset := detectColumnOffset(file, sheetName, rows)
		s.logger.Info("detected column format", "sheet", sheetName, "has_branch_column", offset == 1)

		recordRowError := func(rowNum int, cccd, fullName, msg string) {
			result.Errors = append(result.Errors, dto.FlexPayImportRowError{
				Sheet:     sheetName,
				RowNumber: rowNum,
				CCCD:      cccd,
				Fullname:  fullName,
				Message:   msg,
			})
			result.ErrorCount = len(result.Errors)
		}

		for i := 1; i < len(rows); i++ {
			excelRow := i + 1
			if isRowHidden(file, sheetName, excelRow) {
				continue
			}
			row := rows[i]
			if isDataRowEmpty(row) {
				continue
			}

			result.TotalRows++

			cccd := ""
			if len(row) > 1 {
				cccd = excelkit.Clean(row[1])
			}
			if cccd == "" {
				s.logger.Warn("row missing CCCD", "sheet", sheetName, "row", excelRow)
				recordRowError(excelRow, "", "", "Thiếu mã nhân viên / CCCD (cột B)")
				processedRows++
				if progressCB != nil {
					progressCB(totalRows, processedRows)
				}
				continue
			}

			minCols := 9 + offset
			if len(row) < minCols {
				s.logger.Warn("row has insufficient columns", "sheet", sheetName, "row", excelRow, "got", len(row), "need", minCols)
				recordRowError(excelRow, cccd, "", fmt.Sprintf("Thiếu cột dữ liệu (cần ít nhất %d cột, chỉ có %d cột)", minCols, len(row)))
				processedRows++
				if progressCB != nil {
					progressCB(totalRows, processedRows)
				}
				continue
			}

			projectCode := strings.TrimSpace(row[2])
			position := strings.TrimSpace(row[3])
			// row[4] is phone (old, offset=0) or branch (new, offset=1)
			mobile := excelkit.Clean(row[4+offset])
			if phone.IsCCCDCard(mobile) {
				s.logger.Warn("flexpay import: mobile column holds a CCCD, dropping",
					"sheet", sheetName, "row", excelRow, "cccd", cccd, "value", mobile)
				mobile = ""
			}
			fullName := strings.TrimSpace(row[5+offset])
			bankAccountName := strings.TrimSpace(row[6+offset])
			bankAccountNumber := excelkit.Clean(row[7+offset])
			bankName := strings.TrimSpace(row[8+offset])

			amountIdx := 9 + offset
			var hanMuc uint64
			if len(row) > amountIdx {
				hanMucStr := strings.TrimSpace(row[amountIdx])
				if hanMucStr != "" && hanMucStr != "0" {
					parsed, err := parseCommaNumber(hanMucStr)
					if err != nil {
						s.logger.Warn("row has invalid advance limit", "sheet", sheetName, "row", excelRow, "value", hanMucStr, "error", err)
						recordRowError(excelRow, cccd, fullName, fmt.Sprintf("Hạn mức ứng không hợp lệ: %q", hanMucStr))
						processedRows++
						if progressCB != nil {
							progressCB(totalRows, processedRows)
						}
						continue
					}
					hanMuc = parsed
				}
			}

			if position == "" {
				position = "phổ thông"
			}

			if projectCode == "" || fullName == "" {
				var missing []string
				if projectCode == "" {
					missing = append(missing, "dự án/bộ phận (cột C)")
				}
				if fullName == "" {
					missing = append(missing, "họ và tên")
				}
				recordRowError(excelRow, cccd, fullName, fmt.Sprintf("Thiếu thông tin bắt buộc: %s", strings.Join(missing, ", ")))
				processedRows++
				if progressCB != nil {
					progressCB(totalRows, processedRows)
				}
				continue
			}

			project, projectCreated, err := s.getOrCreateProject(ctx, projectCode, createdBy)
			if err != nil {
				s.logger.Warn("failed to get/create project", "code", projectCode, "error", err)
				recordRowError(excelRow, cccd, fullName, fmt.Sprintf("Lỗi tạo/tìm dự án %q: %v", projectCode, err))
				processedRows++
				if progressCB != nil {
					progressCB(totalRows, processedRows)
				}
				continue
			}
			if projectCreated {
				result.ProjectsCreated++
			} else {
				result.ProjectsSkipped++
			}

			employee, employeeCreated, _, err := s.getOrCreateEmployee(ctx, cccd, fullName, bankAccountNumber, bankAccountName, bankName, mobile, createdBy)
			if err != nil {
				s.logger.Warn("failed to get/create employee", "cccd", cccd, "error", err)
				recordRowError(excelRow, cccd, fullName, fmt.Sprintf("Lỗi tạo/cập nhật nhân viên: %v", err))
				processedRows++
				if progressCB != nil {
					progressCB(totalRows, processedRows)
				}
				continue
			}
			if employeeCreated {
				result.EmployeesCreated++
			} else {
				result.EmployeesSkipped++
			}

			assignment, assignmentCreated, err := s.getOrCreateAssignment(ctx, project.ID, employee.ID, cccd, fullName, position, createdBy)
			if err != nil {
				s.logger.Warn("failed to get/create assignment", "project_id", project.ID, "employee_id", employee.ID, "error", err)
				recordRowError(excelRow, cccd, fullName, fmt.Sprintf("Lỗi tạo phân công: %v", err))
				processedRows++
				if progressCB != nil {
					progressCB(totalRows, processedRows)
				}
				continue
			}
			if assignmentCreated {
				result.AssignmentsCreated++
			} else {
				result.AssignmentsSkipped++
			}

			if shouldNotifyFlexPayZNS(hanMuc, employee.Mobile, assignment) {
				// The card's "Hạn cuối" must match the ENFORCED request window:
				// requests for payroll month M are accepted through the last
				// requestable day (stop day − 1) of month M+1 — not the end
				// of month M. Invalid months cannot be made requestable, so
				// they must not produce a notification.
				expiryDate, err := time.Parse("2006-01", forMonth)
				if err == nil {
					key := fmt.Sprintf("%d:%d", project.ID, employee.ID)
					notification := dto.EmployeeZNSData{
						ProjectID:    project.ID,
						EmployeeID:   employee.ID,
						EmployeeName: fullName,
						Mobile:       employee.Mobile,
						Amount:       int64(hanMuc),
						// following month.
						ExpiryDate: expiryDate.AddDate(0, 1, s.requestStopDay(ctx)-2),
					}
					if pos, exists := employeeZNSIndex[key]; exists {
						employeeZNSData[pos] = notification
					} else {
						employeeZNSIndex[key] = len(employeeZNSData)
						employeeZNSData = append(employeeZNSData, notification)
					}
				}
			}

			// Only create advance payment record if amount column is provided
			// and > 0. Every row with an amount registers, regardless of how
			// the period was funded before — the workbook is the admin's
			// statement of the employee's advanceable amount.
			if hanMuc > 0 {
				assetIDCopy := assetID
				ap := &domain.AdvancePayment{
					ProjectID:          project.ID,
					EmployeeID:         employee.ID,
					ForMonth:           forMonth,
					UploadDate:         uploadDate,
					MaxAdvAmount:       hanMuc,
					LastAppliedAssetID: &assetIDCopy,
				}
				advancePayments = append(advancePayments, ap)
			}

			processedRows++
			if progressCB != nil {
				progressCB(totalRows, processedRows)
			}
		}
	}

	if len(advancePayments) > 0 {
		// Per-row idempotency lives in the SQL: BatchUpsert stamps
		// last_applied_asset_id on every row it touches, and the
		// ON DUPLICATE KEY UPDATE clause skips the salary / max_adv_amount
		// addition when the incoming asset matches the row's last applied
		// one. So a re-enqueued duplicate upload reaches BatchUpsert and
		// the SQL turns it into a no-op per row, with row-level locking
		// keeping concurrent runs safe.
		deduped := dedupeAdvancePayments(advancePayments)

		if err := s.config.AdvancePaymentRepo.BatchUpsert(ctx, deduped); err != nil {
			return nil, errors.Wrap(err, "failed to top up advance payments")
		}

		result.AdvancePaymentsCreated = len(deduped)
		result.AdvancePaymentsSkipped = len(advancePayments) - len(deduped)

		s.logger.Info("topped up advance payments from flex pay import",
			"asset_id", assetID,
			"for_month", forMonth,
			"rows_in_file", len(advancePayments),
			"unique_employees", len(deduped))
	}

	s.logger.Info("imported flexible payroll file",
		"for_month", forMonth,
		"total_rows", result.TotalRows,
		"employees_created", result.EmployeesCreated,
		"projects_created", result.ProjectsCreated,
		"assignments_created", result.AssignmentsCreated,
	)

	if s.config.CacheService != nil {
		if err := s.config.CacheService.DeletePattern(ctx, "dashboard:employees_summary*"); err != nil {
			s.logger.Warn("failed to invalidate employee summary cache", "error", err)
		}
		if err := s.config.CacheService.DeletePattern(ctx, "dashboard:employees_summary_creator*"); err != nil {
			s.logger.Warn("failed to invalidate employee summary creator cache", "error", err)
		}
	}

	// Attach employee ZNS data to result for notification sending
	result.EmployeeZNSData = employeeZNSData
	s.logger.Info("collected employee data for ZNS", "count", len(employeeZNSData))

	return result, nil
}

// shouldNotifyFlexPayZNS keeps the notification recipient cohort identical to
// the import path that creates requestable FlexPay quota: every row that
// registers quota gets the upload notice, nobody else.
func shouldNotifyFlexPayZNS(amount uint64, mobile string, assignment *domain.ProjectEmployee) bool {
	return amount > 0 && mobile != "" && assignment != nil &&
		assignment.PaymentSchedule == string(domain.PaymentScheduleFlexible)
}

func resolveUploadDate(uploadedAt time.Time) string {
	if uploadedAt.IsZero() {
		return clock.Now().Format("2006-01-02")
	}
	return uploadedAt.In(clock.DefaultLocation).Format("2006-01-02")
}

// getOrCreateProject mirrors employee.ImportService.getOrCreateProject (the
// only difference is the created-flag return); the two deliberately stay
// separate — the employee variant's signature and logging are load-bearing
// for its audit trail. The getOrCreateEmployee/getOrCreateAssignment pairs
// below have genuinely diverged (bank validation, StartDate/PaymentSchedule
// parsing live only in the employee variant) and must not be merged.
func (s *Service) getOrCreateProject(ctx context.Context, code string, createdBy uint) (*domain.Project, bool, error) {
	project, err := s.config.ProjectRepo.GetByCode(ctx, code)
	if err == nil {
		return project, false, nil
	}

	if !domain.IsNotFoundError(err) {
		return nil, false, err
	}

	project = &domain.Project{
		Code:          code,
		Name:          code,
		ClientName:    code,
		ProjectStatus: domain.ProjectStatusRunning,
		CreatedBy:     createdBy,
	}

	if err := s.config.ProjectRepo.Create(ctx, project); err != nil {
		return nil, false, err
	}

	return project, true, nil
}

func (s *Service) getOrCreateEmployee(ctx context.Context, cccd, name, accountNumber, accountName, bankName, mobile string, createdBy uint) (*domain.Employee, bool, bool, error) {
	employee, err := s.config.EmployeeService.GetEmployeeByCCCD(ctx, cccd)
	if err == nil {
		needsUpdate := false

		// Update fullname if different
		if name != "" && employee.Fullname != name {
			employee.Fullname = name
			needsUpdate = true
		}

		// Update bank info if account number is different or provided
		if accountNumber != "" {
			newBankID := s.resolveBankID(ctx, bankName)
			needsUpdate = applyImportBankUpdate(employee, newBankID, accountNumber, accountName,
				func(bankID *uint, no, name string) (status string, reason *string, allowed bool) {
					verdict, ok := s.config.EmployeeService.CheckBankUpdate(ctx, bankID, no, name)
					return verdict.Status, verdict.Reason, ok
				})
		}

		// Update mobile if different, unless another active employee already holds it.
		if mobile != "" && employee.Mobile != mobile {
			mobileTaken := false
			if s.config.EmployeeRepo != nil {
				if holders, checkErr := s.config.EmployeeRepo.ListByMobile(ctx, mobile); checkErr == nil {
					for _, holder := range holders {
						if holder.ID != employee.ID {
							mobileTaken = true
							break
						}
					}
				}
			}
			if mobileTaken {
				s.logger.Warn("flexpay import: skipping duplicate mobile update",
					"cccd", cccd, "employee_id", employee.ID, "mobile", mobile)
			} else {
				employee.Mobile = mobile
				needsUpdate = true
			}
		}

		if needsUpdate {
			if err := s.config.EmployeeRepo.Update(ctx, employee); err != nil {
				return nil, false, false, fmt.Errorf("failed to update employee info: %w", err)
			}
		}

		if employee.UserID == nil {
			if err := s.config.EmployeeService.EnsureEmployeeUserAccount(ctx, employee.ID); err != nil {
				return nil, false, false, fmt.Errorf("failed to create employee user account: %w", err)
			}
		}

		return employee, false, needsUpdate, nil
	}

	bankID := s.resolveBankID(ctx, bankName)
	employee = &domain.Employee{
		Fullname:          name,
		CCCD:              cccd,
		BankAccountNumber: accountNumber,
		BankAccountName:   accountName,
		BankID:            bankID,
		Mobile:            mobile,
		CreatedBy:         createdBy,
	}

	createdEmployee, err := s.config.EmployeeService.CreateEmployeeFromImport(ctx, employee, createdBy)
	if err != nil && employee.Mobile != "" && strings.Contains(err.Error(), constants.MsgEmployeeMobileTakenVN) {
		// Another active employee already owns this phone number (e.g. family
		// members sharing a phone). Don't drop the payroll row and block their
		// advance limit: register the employee without the colliding phone so
		// their quota lands, the existing holder's phone login stays intact,
		// and ops can fill a unique phone from the missing-mobile nudge list.
		s.logger.Warn("flexpay import: duplicate mobile on new employee, registering without mobile",
			"cccd", cccd, "fullname", name, "mobile", employee.Mobile)
		originalErr := err
		employee.Mobile = ""
		createdEmployee, err = s.config.EmployeeService.CreateEmployeeFromImport(ctx, employee, createdBy)
		if err != nil {
			if strings.Contains(err.Error(), constants.MsgEmployeeMobileRequiredVN) {
				return nil, false, false, originalErr
			}
			return nil, false, false, err
		}
		return createdEmployee, true, false, nil
	}
	if err != nil {
		return nil, false, false, err
	}

	return createdEmployee, true, false, nil
}

// bankTupleChanged reports whether the proposed tuple differs from the
// employee's stored one. Unchanged tuples skip the provider call entirely —
// most rows in a monthly re-upload are identical.
func bankTupleChanged(emp *domain.Employee, newBankID *uint, accountNumber, accountName string) bool {
	if emp.BankAccountNumber != accountNumber || emp.BankAccountName != accountName {
		return true
	}
	if (emp.BankID == nil) != (newBankID == nil) {
		return true
	}
	return emp.BankID != nil && newBankID != nil && *emp.BankID != *newBankID
}

// applyImportBankUpdate merges an import row's proposed bank tuple onto the
// loaded employee, gated by the provider's account verdict.
//
//   - unchanged tuple → no write, no provider call, false.
//   - changed + allowed (valid / unverified fail-open / validation disabled)
//     → write the tuple, stamp the verdict status fields when a verdict was
//     produced, true.
//   - changed + OnePay confirmed invalid → keep the STORED tuple (never
//     overwrite a working bank with a wrong one), stamp the invalid verdict
//     so the row surfaces in the warning list, true (name/mobile still flow).
//
// check is the injected verdict source (EmployeeService.CheckBankUpdate);
// status "" means validation is disabled and nothing is stamped.
func applyImportBankUpdate(
	emp *domain.Employee,
	newBankID *uint,
	accountNumber, accountName string,
	check func(bankID *uint, no, name string) (status string, reason *string, allowed bool),
) bool {
	// A blank holder-name cell proposes the stored name: the verifier must
	// see the tuple that would actually end up on the record, and the stored
	// name must survive the merge.
	if accountName == "" {
		accountName = emp.BankAccountName
	}

	if !bankTupleChanged(emp, newBankID, accountNumber, accountName) {
		return false
	}

	status, reason, allowed := check(newBankID, accountNumber, accountName)
	if !allowed {
		// OnePay confirmed the account bad: keep the stored tuple, flag it.
		emp.BankAccountStatus = status
		emp.BankAccountInvalidReason = reason
		now := clock.Now()
		emp.BankAccountValidatedAt = &now
		return true
	}

	emp.BankAccountNumber = accountNumber
	if accountName != "" {
		emp.BankAccountName = accountName
	}
	if newBankID != nil {
		emp.BankID = newBankID
	}
	if status != "" {
		emp.BankAccountStatus = status
		emp.BankAccountInvalidReason = reason
		now := clock.Now()
		emp.BankAccountValidatedAt = &now
	}
	return true
}

func (s *Service) resolveBankID(ctx context.Context, bankName string) *uint {
	return s.config.EmployeeService.ResolveBankID(ctx, bankName)
}

func parseCommaNumber(s string) (uint64, error) {
	cleaned := strings.TrimSpace(s)
	cleaned = strings.TrimSuffix(cleaned, "₫")
	cleaned = strings.TrimSuffix(cleaned, "đ")
	cleaned = strings.TrimSuffix(cleaned, "Đ")
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" || cleaned == "-" {
		return 0, nil
	}
	cleaned = strings.ReplaceAll(cleaned, ",", "")
	cleaned = strings.ReplaceAll(cleaned, " ", "")
	if idx := strings.IndexByte(cleaned, '.'); idx >= 0 {
		frac := cleaned[idx+1:]
		if frac != "" && strings.Trim(frac, "0") == "" {
			cleaned = cleaned[:idx]
		}
	}
	result, err := strconv.ParseUint(cleaned, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid number %q: %w", s, err)
	}
	return result, nil
}

// getOrCreateAssignment returns the existing active assignment (creating one if
// absent), so callers can read fields like CheckInEnabled without a second
// lookup. The bool is true when a new assignment was created.
func (s *Service) getOrCreateAssignment(ctx context.Context, projectID, employeeID uint, employeeCCCD, employeeName, position string, createdBy uint) (*domain.ProjectEmployee, bool, error) {
	existing, err := s.config.ProjectEmployeeRepo.GetActiveAssignmentByProjectAndEmployee(ctx, projectID, employeeID)
	if err == nil && existing != nil {
		return existing, false, nil
	}

	if position == "" {
		position = "phổ thông"
	}

	// Continue coverage from the employee's last recorded timesheet (else 1st
	// of current month) instead of a fixed month start, so imported advance
	// records never fall before the assignment's coverage.
	startDate, suggestErr := s.config.EmployeeService.SuggestAssignmentStart(ctx, employeeID)
	if suggestErr != nil {
		return nil, false, fmt.Errorf("failed to suggest assignment start date: %w", suggestErr)
	}

	assignment := &domain.ProjectEmployee{
		ProjectID:       projectID,
		EmployeeID:      employeeID,
		EmployeeName:    employeeName,
		EmployeeCCCD:    employeeCCCD,
		Position:        position,
		StartDate:       startDate,
		PaymentSchedule: string(domain.PaymentScheduleFlexible),
		// Explicit so the returned struct matches the DB default and a later
		// full-row Save cannot persist the zero value as paused.
		AdvanceRequestEnabled: true,
		CreatedBy:             createdBy,
	}

	if err := s.config.ProjectEmployeeRepo.Create(ctx, assignment); err != nil {
		return nil, false, err
	}

	return assignment, true, nil
}
