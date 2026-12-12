import { useNavigate, useLocation } from "react-router-dom";
import { getConsoleKicker } from "@/lib/console";
// W13c: lucide → verified @untitledui/icons.
import { ArrowLeft, Calendar, Download01, Users01 } from "@untitledui/icons";
import { Button } from "@/components/ui/button";
import { MobilePageHeader } from "@/components/shared/MobilePageHeader";
import { MobileSearchInput } from "@/components/shared/MobileSearchInput";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { AdvancePaymentMobileEmployeeList } from "@/components/advance-payment/AdvancePaymentMobileEmployeeList";
import { useAdvancePaymentsPage } from "@/hooks/advance-payment/useAdvancePaymentsPage";
import { formatMonthDisplay } from "@/utils/advancePaymentHelpers";
import type { FlexPayEmployeeListItem } from "@/types/api/advance-payment.types";
import { useState, useCallback } from "react";
import { EmployeeDetailSheet } from "@/components/advance-payment/EmployeeDetailSheet";

const EmployeeListPage = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [selectedEmployee, setSelectedEmployee] =
    useState<FlexPayEmployeeListItem | null>(null);

  const page = useAdvancePaymentsPage({ employeesTabActive: true });

  const handleViewEmployeeDetail = useCallback(
    (emp: FlexPayEmployeeListItem) => {
      setSelectedEmployee(emp);
    },
    [],
  );

  return (
    <div className="flex min-h-full flex-col pb-[calc(5rem+env(safe-area-inset-bottom))]">
      <MobilePageHeader
        title="Danh sách nhân viên"
        subtitle="Hạn mức ứng lương theo tháng"
        icon={Users01}
        kicker={getConsoleKicker(location.pathname)}
        sticky={false}
        bordered={false}
        actions={
          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Quay lại" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        }
      />

      {/* Content */}
      <div className="flex-1 px-4 py-3 space-y-3">
        {/* Search + export */}
        <div className="flex gap-2">
          <MobileSearchInput
            value={page.flexPaySearchInput}
            onChange={page.setFlexPaySearchInput}
            onSearch={page.handleFlexPaySearch}
            placeholder="Tìm tên hoặc CCCD..."
            className="h-11"
          />
          <Button
            variant="outline"
            size="sm"
            className="h-11 min-w-11 px-3 shrink-0"
            onClick={page.handleExportFlexPayEmployees}
            disabled={page.exportFlexPayMutation.isPending}
            aria-label="Xuất danh sách"
          >
            <Download01 className="h-4 w-4" />
          </Button>
        </div>

        {/* Month + sort — two-row mobile filter block */}
        <div className="space-y-1.5">
          <Select
            value={page.selectedViewMonth ?? ""}
            onValueChange={(v) => page.setSelectedViewMonth(v || undefined)}
          >
            <SelectTrigger
              aria-label="Tháng ứng lương"
              className="h-auto min-h-11 w-full sm:h-auto sm:min-h-11 [&>span]:line-clamp-none [&>svg]:shrink-0"
            >
              <div className="flex min-w-0 items-center gap-2 text-left">
                <Calendar
                  className="h-4 w-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <SelectValue placeholder="Chọn tháng" />
              </div>
            </SelectTrigger>
            <SelectContent>
              {page.availableMonths.length === 0 ? (
                <SelectItem value="none" disabled>
                  Chưa có dữ liệu
                </SelectItem>
              ) : (
                page.availableMonths.map((m) => (
                  <SelectItem key={m.forMonth} value={m.forMonth}>
                    {formatMonthDisplay(m.forMonth)} ({m.employeeCount} NV)
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>

          <div className="console-filter-bar">
            <Select
              value={page.flexPayFilters.sortBy ?? "max_advance_amount"}
              onValueChange={page.handleFlexPaySort}
            >
              <SelectTrigger
                aria-label="Sắp xếp nhân viên"
                className="h-auto min-h-11 min-w-0 flex-1 sm:h-auto sm:min-h-11 [&>span]:line-clamp-none [&>svg]:shrink-0"
              >
                <SelectValue placeholder="Sắp xếp theo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="max_advance_amount">Hạn mức</SelectItem>
                <SelectItem value="utilized_amount">Đã dùng</SelectItem>
                <SelectItem value="pending_amount">Chờ xử lý</SelectItem>
                <SelectItem value="available_amount">Có thể ứng</SelectItem>
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="outline"
              className="h-11 min-h-11 min-w-20 shrink-0 sm:h-11"
              onClick={() =>
                page.handleFlexPaySort(
                  page.flexPayFilters.sortBy ?? "max_advance_amount",
                )
              }
            >
              {page.flexPayFilters.sortOrder === "ASC" ? "Tăng" : "Giảm"}
            </Button>
          </div>
        </div>

        {/* Employee list */}
        <AdvancePaymentMobileEmployeeList
          employees={page.flexPaySearchState.items}
          onEmployeePress={handleViewEmployeeDetail}
          pagination={
            page.flexPaySearchState.isInterim ? undefined : page.flexPayPagination
          }
          onPageChange={page.handleFlexPayPageChange}
          searchTerm={page.flexPaySearchState.searchTerm}
          isSearching={page.flexPaySearchState.isSearching}
          isLoading={page.flexPayIsLoading}
          resultCount={page.flexPaySearchState.resultCount}
        />
      </div>

      {/* Employee detail sheet (stays as sheet since it's a detail overlay) */}
      <EmployeeDetailSheet
        employee={selectedEmployee}
        onClose={() => setSelectedEmployee(null)}
      />
    </div>
  );
};

export default EmployeeListPage;
