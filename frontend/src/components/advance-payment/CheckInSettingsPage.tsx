import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Download,
  Loader2,
  PowerOff,
  ScanFace,
} from "lucide-react";
import { SearchLg, X } from "@untitledui/icons";

import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { getConsoleKicker } from "@/lib/console";
import { CheckInEmployeeCard } from "@/components/advance-payment/CheckInEmployeeCard";
import { CheckInMarkAttendanceDialog } from "@/components/advance-payment/CheckInMarkAttendanceDialog";
import { CheckInMonthSelector } from "@/components/advance-payment/CheckInMonthSelector";
import { CheckInStartMonthDialog } from "@/components/advance-payment/CheckInStartMonthDialog";
import {
  useCheckInConfigurableProjects,
  useInfiniteCheckInConfiguration,
  useDisableInactiveCheckInEmployees,
  useDisablePendingCheckInEmployees,
  useExportCheckInEmployees,
  useToggleCheckInEnabled,
} from "@/hooks/api/useProjectEmployees";
import { useInfiniteScroll } from "@/hooks/use-infinite-scroll";
import { useDebouncedInput } from "@/hooks/useDebouncedInput";
import { cn } from "@/lib/utils";
import type {
  CheckInConfigurationEmployee,
  CheckInConfigurationStatus,
  CheckInStartMonth,
} from "@/types/api/project-employee.types";
import {
  buildCheckInStatusFilters,
  DEFAULT_CHECK_IN_PAGE_SIZE,
  flattenCheckInConfigurationEmployees,
  formatCheckInMonth,
  getCurrentCheckInMonthValue,
} from "@/utils/checkInSettingsHelpers";
import {
  matchesSearchFields,
  resolveSearchListState,
} from "@/utils/textSearch";

type BulkAction = "inactive" | "pending" | null;

export default function CheckInSettingsPage() {
  const navigate = useNavigate();
  const location = useLocation();
  // adv_partner shares this page but has no /admin/attendances permission
  // (Casbin), so attendance marking is only rendered on the admin view.
  const isAdminView = !location.pathname.startsWith("/adv-partner/");
  const returnPath = isAdminView
    ? "/admin/advance-payments"
    : "/adv-partner/advance-payments";

  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [status, setStatus] = useState<CheckInConfigurationStatus>("enabled");
  const [searchInput, setSearchInput] = useState("");
  const [committedSearch, setCommittedSearch] = useState("");
  const {
    localValue: searchValue,
    handleChange: handleSearchInputChange,
    handleClear: handleClearSearch,
  } = useDebouncedInput(searchInput, setCommittedSearch, 300, setSearchInput);
  const [selectedMonth, setSelectedMonth] = useState(getCurrentCheckInMonthValue);
  const [pendingEmployeeId, setPendingEmployeeId] = useState<number | null>(null);
  const [markTarget, setMarkTarget] = useState<{ employeeId: number; employeeName: string } | null>(null);
  const [bulkAction, setBulkAction] = useState<BulkAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Enabling (and moving an already-queued enable) always goes through the
  // start-month choice, so the day-1 activation is never implicit.
  const [startMonthTarget, setStartMonthTarget] = useState<{
    employeeId: number;
    employeeName: string;
    isReschedule: boolean;
  } | null>(null);

  const projectsQuery = useCheckInConfigurableProjects();
  const flexibleProjects = useMemo(
    () => (projectsQuery.data ?? []).filter(
      (project) => project.is_flexible && project.status === "active",
    ),
    [projectsQuery.data],
  );

  useEffect(() => {
    if (flexibleProjects.length === 0) return;
    if (flexibleProjects.some((project) => project.id === selectedProjectId)) return;
    setSelectedProjectId(flexibleProjects[0].id);
  }, [flexibleProjects, selectedProjectId]);

  const queryParams = useMemo(() => {
    const trimmedSearch = committedSearch.trim();
    return {
      pageSize: DEFAULT_CHECK_IN_PAGE_SIZE,
      status,
      month: selectedMonth,
      ...(trimmedSearch ? { search: trimmedSearch } : {}),
    };
  }, [committedSearch, selectedMonth, status]);

  const configurationQuery = useInfiniteCheckInConfiguration(
    selectedProjectId ?? 0,
    queryParams,
    Boolean(selectedProjectId),
  );
  const toggleMutation = useToggleCheckInEnabled();
  const disableInactiveMutation = useDisableInactiveCheckInEmployees();
  const disablePendingMutation = useDisablePendingCheckInEmployees();
  const { exportCheckInEmployees, isExporting } = useExportCheckInEmployees();

  const configuration = configurationQuery.data?.pages[0];
  const summary = configuration?.summary;
  const serverEmployees = useMemo(
    () => flattenCheckInConfigurationEmployees(configurationQuery.data?.pages),
    [configurationQuery.data?.pages],
  );
  const isConfigurationLoading = Boolean(configurationQuery.isLoading);
  const isConfigurationFetching = Boolean(configurationQuery.isFetching);
  const isConfigurationFetchingNextPage = Boolean(
    configurationQuery.isFetchingNextPage,
  );
  const isConfigurationPlaceholderData = Boolean(
    configurationQuery.isPlaceholderData,
  );
  const isSearchQueryFetching =
    isConfigurationFetching && !isConfigurationFetchingNextPage;

  const poolKey = `${selectedProjectId ?? "none"}::${status}::${selectedMonth}`;
  const [cachedBasePool, setCachedBasePool] = useState<{
    key: string;
    items: CheckInConfigurationEmployee[];
  }>({ key: poolKey, items: [] });

  useEffect(() => {
    const hasCommittedSearch = Boolean(committedSearch.trim());
    setCachedBasePool((prev) => {
      const isSettledUnfiltered =
        !hasCommittedSearch &&
        !isConfigurationLoading &&
        !isConfigurationPlaceholderData &&
        configuration !== undefined;

      if (prev.key !== poolKey) {
        return isSettledUnfiltered
          ? { key: poolKey, items: serverEmployees }
          : { key: poolKey, items: [] };
      }

      if (isSettledUnfiltered) {
        const isUnchanged =
          prev.items.length === serverEmployees.length &&
          prev.items.every((item, index) => {
            const next = serverEmployees[index];
            return (
              item === next ||
              (item.assignment_id === next.assignment_id &&
                item.employee_name === next.employee_name &&
                item.employee_cccd === next.employee_cccd &&
                item.employee_code === next.employee_code &&
                item.check_in_enabled === next.check_in_enabled &&
                item.pending_check_in_enable === next.pending_check_in_enable &&
                item.attendance_count === next.attendance_count &&
                item.last_check_in_at === next.last_check_in_at)
            );
          });
        if (!isUnchanged) {
          return { key: poolKey, items: serverEmployees };
        }
      }

      return prev;
    });
  }, [
    poolKey,
    committedSearch,
    isConfigurationLoading,
    isConfigurationPlaceholderData,
    configuration,
    serverEmployees,
  ]);

  const searchState = useMemo(
    () =>
      resolveSearchListState({
        serverItems: serverEmployees,
        cachedBaseItems:
          cachedBasePool.key === poolKey ? cachedBasePool.items : [],
        getKey: (employee) => String(employee.assignment_id),
        liveSearch: searchInput,
        committedSearch,
        isLoading: isConfigurationLoading,
        isFetching: isSearchQueryFetching,
        isPlaceholderData: isConfigurationPlaceholderData,
        serverTotalRecords: configuration?.pagination.totalRecords,
        // Must match ProjectEmployeeFilters.GetSearchFields() on the server:
        // employee_name, employee_cccd, employee_code.
        matchesItem: (employee, query) =>
          matchesSearchFields(query, [
            employee.employee_name,
            employee.employee_cccd,
            employee.employee_code,
          ]),
      }),
    [
      serverEmployees,
      cachedBasePool,
      poolKey,
      searchInput,
      committedSearch,
      isConfigurationLoading,
      isSearchQueryFetching,
      isConfigurationPlaceholderData,
      configuration?.pagination.totalRecords,
    ],
  );
  const employees = searchState.items;
  const selectedProject = flexibleProjects.find(
    (project) => project.id === selectedProjectId,
  );
  const monthLabel = formatCheckInMonth(configuration?.month);
  const isMutating =
    toggleMutation.isPending ||
    disableInactiveMutation.isPending ||
    disablePendingMutation.isPending;
  const statusFilters = buildCheckInStatusFilters(summary);
  const isCurrentMonth = selectedMonth === getCurrentCheckInMonthValue();
  const { observerRef } = useInfiniteScroll({
    hasMore: Boolean(configurationQuery.hasNextPage) && !searchState.isInterim,
    isLoading: isConfigurationFetchingNextPage,
    onLoadMore: () => {
      void configurationQuery.fetchNextPage();
    },
    enabled: !searchState.isInterim && employees.length > 0,
    rootMargin: "320px",
    threshold: 0.1,
  });

  const handleStartMonthConfirm = (startMonth: CheckInStartMonth) => {
    if (!selectedProjectId || !startMonthTarget) return;
    setActionError(null);
    setPendingEmployeeId(startMonthTarget.employeeId);
    toggleMutation.mutate(
      {
        projectId: selectedProjectId,
        employeeId: startMonthTarget.employeeId,
        // A pending row is already an enable request: re-sending "enable" with
        // the other month is what moves its activation.
        enabled: true,
        startMonth,
      },
      {
        onSuccess: () => setStartMonthTarget(null),
        onError: (error: unknown) => {
          const apiError = error as {
            response?: { data?: { message?: string } };
            message?: string;
          };
          setActionError(
            apiError.response?.data?.message ||
              apiError.message ||
              "Không thể cập nhật điểm danh. Vui lòng thử lại.",
          );
        },
        onSettled: () => setPendingEmployeeId(null),
      },
    );
  };

  const handleExport = () => {
    if (!selectedProjectId || isExporting) return;
    const trimmedSearch = searchState.searchTerm;
    setActionError(null);
    void exportCheckInEmployees(selectedProjectId, {
      status,
      month: selectedMonth,
      ...(trimmedSearch ? { search: trimmedSearch } : {}),
    }).catch((error: unknown) => {
      const apiError = error as {
        response?: { data?: { message?: string } };
        message?: string;
      };
      setActionError(
        apiError.response?.data?.message ||
          apiError.message ||
          "Không thể xuất danh sách. Vui lòng thử lại.",
      );
    });
  };

  const handleStatusChange = (value: CheckInConfigurationStatus) => {
    setStatus(value);
    setActionError(null);
  };

  const setMarkTargetFromEmployee = (employee: CheckInConfigurationEmployee) => {
    setActionError(null);
    setMarkTarget({ employeeId: employee.employee_id, employeeName: employee.employee_name });
  };

  const handleProjectChange = (value: string) => {
    setSelectedProjectId(Number(value));
    setStatus("enabled");
    handleClearSearch();
    setActionError(null);
  };

  const handleToggleEmployee = (employee: CheckInConfigurationEmployee) => {
    if (!selectedProjectId || isMutating) return;
    setActionError(null);
    if (employee.check_in_enabled) {
      setPendingEmployeeId(employee.employee_id);
      toggleMutation.mutate(
        { projectId: selectedProjectId, employeeId: employee.employee_id, enabled: false },
        {
          onError: (error: unknown) => {
            const apiError = error as {
              response?: { data?: { message?: string } };
              message?: string;
            };
            setActionError(
              apiError.response?.data?.message ||
                apiError.message ||
                "Không thể cập nhật điểm danh. Vui lòng thử lại.",
            );
          },
          onSettled: () => setPendingEmployeeId(null),
        },
      );
      return;
    }
    // Off (or queued for a month the admin may want to change) → ask which
    // month the service starts on.
    setStartMonthTarget({
      employeeId: employee.employee_id,
      employeeName: employee.employee_name,
      isReschedule: Boolean(employee.pending_check_in_enable),
    });
  };

  const handleBulkAction = () => {
    if (!selectedProjectId || !bulkAction) return;
    setActionError(null);
    const mutation = bulkAction === "inactive"
      ? disableInactiveMutation
      : disablePendingMutation;
    mutation.mutate(
      { projectId: selectedProjectId },
      {
        onSuccess: () => {
          setBulkAction(null);
        },
        onError: (error: unknown) => {
          const apiError = error as {
            response?: { data?: { message?: string } };
            message?: string;
          };
          setBulkAction(null);
          setActionError(
            apiError.response?.data?.message ||
              apiError.message ||
              "Không thể cập nhật nhóm nhân viên. Vui lòng thử lại.",
          );
        },
      },
    );
  };

  const bulkCount = bulkAction === "pending" ? summary?.pending ?? 0 : summary?.inactive ?? 0;
  const bulkPending = bulkAction === "pending"
    ? disablePendingMutation.isPending
    : disableInactiveMutation.isPending;

  return (
    <main className="mx-auto w-full max-w-[1440px] space-y-4 p-3 pb-24 sm:p-4 lg:p-6">
      <div>
        <Button
          type="button"
          variant="ghost"
          className="mb-2 h-11 min-h-11 w-fit gap-2 px-1.5 text-sm sm:h-9 sm:min-h-0"
          onClick={() => navigate(returnPath)}
          aria-label="Quay lại"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Quay lại
        </Button>
        <PageHeader
          title="Cấu hình điểm danh"
          description="Quản lý quyền và theo dõi mức sử dụng theo dự án."
          icon={ScanFace}
          kicker={getConsoleKicker(location.pathname)}
        >
          <div className="w-full min-w-0 space-y-1 sm:w-80">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="check-in-project">
              Dự án
            </label>
            <SearchableSelect
              triggerId="check-in-project"
              value={selectedProjectId ? String(selectedProjectId) : ""}
              onChange={handleProjectChange}
              placeholder="Chọn dự án..."
              searchPlaceholder="Tìm dự án..."
              triggerClassName="w-full"
              options={flexibleProjects.map((project) => ({
                value: String(project.id),
                label: `${project.name}${project.code ? ` (${project.code})` : ""}`,
              }))}
            />
          </div>
        </PageHeader>
      </div>

      {projectsQuery.isLoading ? (
        <div className="flex gap-2 overflow-hidden">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-11 w-36 shrink-0 rounded-lg" />
          ))}
        </div>
      ) : projectsQuery.isError ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-12 text-center">
          <h2 className="font-semibold text-foreground">Không thể tải danh sách dự án</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Kiểm tra kết nối hoặc quyền truy cập rồi thử lại.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-4 h-11 min-h-11 sm:h-9 sm:min-h-0"
            onClick={() => projectsQuery.refetch()}
          >
            Thử lại
          </Button>
        </div>
      ) : flexibleProjects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4">
          <EmptyState
            title="Không có dự án linh động"
            description="Chỉ dự án linh động mới sử dụng cấu hình điểm danh."
            size="sm"
          />
        </div>
      ) : (
        <>
          <div
            role="tablist"
            aria-label="Lọc trạng thái điểm danh"
            className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg bg-muted p-1"
          >
            {statusFilters.map((filter) => (
              <button
                key={filter.value}
                type="button"
                role="tab"
                aria-selected={status === filter.value}
                onClick={() => handleStatusChange(filter.value)}
                className={cn(
                  "flex h-11 shrink-0 items-center gap-2 rounded-md border border-transparent px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9",
                  status === filter.value
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{filter.label}</span>
                {filter.count !== undefined ? (
                  <span
                    className={cn(
                      "rounded-md px-1.5 py-0.5 text-xs tabular-nums text-foreground",
                      status === filter.value ? "bg-muted" : "bg-background/70",
                    )}
                  >
                    {filter.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          <section className="space-y-3" aria-label="Danh sách cấu hình điểm danh">
            <div className="console-filter-bar flex-wrap gap-2 p-3 sm:gap-3 lg:flex-nowrap lg:justify-between">
              <div className="min-w-0 flex-1 space-y-1 lg:max-w-md">
                <label htmlFor="check-in-employee-search" className="text-xs font-medium text-muted-foreground">
                  Tìm kiếm nhân viên
                </label>
                <div
                  className={cn(
                    "inline-flex h-11 min-h-11 w-full items-center gap-2 rounded-md px-3 py-0 text-base sm:h-9 sm:min-h-9 sm:px-2.5 sm:text-sm",
                    "border border-border/60 bg-card text-muted-foreground",
                    "hover:border-border hover:text-foreground transition-colors duration-100",
                    "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20",
                  )}
                >
                  <SearchLg className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
                  <input
                    id="check-in-employee-search"
                    type="text"
                    value={searchValue}
                    onChange={handleSearchInputChange}
                    placeholder="Tên, CCCD hoặc mã nhân viên..."
                    className="h-11 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground sm:h-8 sm:text-sm"
                  />
                  {searchValue && (
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg opacity-50 transition-all hover:bg-muted hover:opacity-100 sm:-mr-1.5 sm:h-8 sm:w-8"
                      aria-label="Xóa tìm kiếm"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                <CheckInMonthSelector
                  value={selectedMonth}
                  onValueChange={(value) => {
                    setSelectedMonth(value);
                    setActionError(null);
                  }}
                />
                <p
                  className="mr-auto min-w-[5.5rem] text-xs tabular-nums text-muted-foreground lg:mr-1 lg:text-right"
                  aria-live="polite"
                >
                  <span className="block font-semibold text-foreground">
                    {searchState.resultCount}
                  </span>
                  kết quả
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-11 min-h-11 gap-1.5 px-3 text-sm sm:h-9 sm:min-h-0"
                  disabled={isExporting || searchState.isSearching || searchState.resultCount === 0}
                  onClick={handleExport}
                  aria-label="Xuất danh sách tự chấm công ra Excel"
                >
                  {isExporting ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Download className="h-4 w-4" aria-hidden />
                  )}
                  Xuất Excel
                </Button>
                {isCurrentMonth && status === "inactive" && (summary?.inactive ?? 0) > 0 ? (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    className="h-11 min-h-11 gap-1.5 px-3 text-sm sm:h-9 sm:min-h-0"
                    disabled={isMutating}
                    onClick={() => setBulkAction("inactive")}
                    aria-label={`Tắt tất cả ${summary?.inactive ?? 0} nhân viên chưa điểm danh`}
                  >
                    <PowerOff className="h-4 w-4" aria-hidden />
                    Tắt tất cả ({summary?.inactive ?? 0})
                  </Button>
                ) : null}
                {isCurrentMonth && status === "pending" && (summary?.pending ?? 0) > 0 ? (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    className="h-11 min-h-11 gap-1.5 px-3 text-sm sm:h-9 sm:min-h-0"
                    disabled={isMutating}
                    onClick={() => setBulkAction("pending")}
                    aria-label={`Hủy chờ tất cả ${summary?.pending ?? 0} nhân viên`}
                  >
                    <PowerOff className="h-4 w-4" aria-hidden />
                    Hủy chờ tất cả ({summary?.pending ?? 0})
                  </Button>
                ) : null}
              </div>
            </div>

            {actionError ? (
              <Alert variant="destructive">
                <AlertDescription>{actionError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="console-panel">
              <div className="console-panel-body">
            {searchState.hasActiveSearch ? (
              <div
                role="status"
                aria-live="polite"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
              >
                <p className="min-w-0 break-words font-medium tabular-nums text-foreground">
                  {`${searchState.resultCount} kết quả cho "${searchState.searchTerm}"`}
                </p>
                {searchState.isSearching ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-primary">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                    Đang tìm…
                  </span>
                ) : null}
              </div>
            ) : null}

            {configurationQuery.isError && !configuration ? (
              <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-10 text-center">
                <h2 className="font-semibold text-foreground">Không thể tải danh sách</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Kiểm tra kết nối và thử tải lại dữ liệu.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  className="mt-4 h-11 min-h-11 sm:h-9 sm:min-h-0"
                  onClick={() => configurationQuery.refetch()}
                >
                  Thử lại
                </Button>
              </div>
            ) : isConfigurationLoading && !searchState.hasActiveSearch ? (
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" aria-label="Đang tải nhân viên">
                {Array.from({ length: 6 }).map((_, index) => (
                  <Skeleton key={index} className="h-[10.5rem] rounded-lg" />
                ))}
              </div>
            ) : employees.length === 0 ? (
              searchState.hasActiveSearch && searchState.isSearching ? (
                <div
                  className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
                  aria-hidden="true"
                >
                  {Array.from({ length: 6 }).map((_, index) => (
                    <Skeleton key={index} className="h-[10.5rem] rounded-lg" />
                  ))}
                </div>
              ) : searchState.hasActiveSearch ? (
                <div className="rounded-xl border border-dashed border-border px-4">
                  <EmptyState
                    variant="search"
                    title="Không tìm thấy nhân viên nào"
                    description={`Không có nhân viên nào khớp với "${searchState.searchTerm}"`}
                    size="sm"
                  />
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-border px-4">
                  <EmptyState
                    title="Không có nhân viên trong nhóm này"
                    description="Chọn nhóm khác để tiếp tục quản lý."
                    size="sm"
                  />
                </div>
              )
            ) : (
              <div
                role="list"
                aria-label="Nhân viên cấu hình điểm danh"
                className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
              >
                {employees.map((employee) => (
                  <CheckInEmployeeCard
                    key={employee.assignment_id}
                    employee={employee}
                    disabled={isMutating}
                    pending={pendingEmployeeId === employee.employee_id}
                    canMark={isAdminView && isCurrentMonth && employee.check_in_enabled && !employee.pending_check_in_enable}
                    onToggle={handleToggleEmployee}
                    onMark={setMarkTargetFromEmployee}
                  />
                ))}
              </div>
            )}

            {!searchState.isInterim && employees.length > 0 ? (
              <div
                ref={observerRef}
                className="flex min-h-11 items-center justify-center border-t border-border pt-3 text-xs text-muted-foreground"
                aria-live="polite"
              >
                {configurationQuery.isFetchNextPageError ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-11 min-h-11 sm:h-8 sm:min-h-0"
                    aria-label="Thử tải thêm nhân viên"
                    onClick={() => {
                      void configurationQuery.fetchNextPage();
                    }}
                  >
                    Thử tải thêm
                  </Button>
                ) : configurationQuery.isFetchingNextPage ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    Đang tải thêm nhân viên...
                  </span>
                ) : configurationQuery.hasNextPage ? (
                  "Cuộn để tải thêm"
                ) : (
                  `Đã hiển thị tất cả ${employees.length} nhân viên`
                )}
              </div>
            ) : null}
              </div>
            </div>
          </section>
        </>
      )}

      <AlertDialog open={bulkAction !== null} onOpenChange={(open) => !open && setBulkAction(null)}>
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {bulkAction === "pending"
                ? `Hủy kích hoạt đang chờ của ${bulkCount} nhân viên?`
                : `Tắt điểm danh cho ${bulkCount} nhân viên?`}
            </AlertDialogTitle>
            <AlertDialogDescription className="leading-6">
              {bulkAction === "pending" ? (
                <>
                  Hệ thống sẽ kiểm tra lại và hủy toàn bộ yêu cầu kích hoạt đang chờ của dự án{" "}
                  <span className="font-medium text-foreground">{selectedProject?.name}</span>. Thao tác
                  áp dụng cho toàn bộ kết quả, không chỉ trang đang xem.
                </>
              ) : (
                <>
                  Hệ thống sẽ kiểm tra lại và tắt toàn bộ nhân viên chưa điểm danh của dự án{" "}
                  <span className="font-medium text-foreground">{selectedProject?.name}</span> trong{" "}
                  {monthLabel}. Nhân viên đã phát sinh điểm danh sẽ không bị ảnh hưởng.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Giữ nguyên</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="min-h-11"
              disabled={bulkPending}
              onClick={handleBulkAction}
            >
              {bulkPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {bulkAction === "pending" ? "Xác nhận hủy chờ" : "Xác nhận tắt"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <CheckInStartMonthDialog
        open={startMonthTarget !== null}
        onOpenChange={(open) => !open && setStartMonthTarget(null)}
        employeeName={startMonthTarget?.employeeName ?? ""}
        isReschedule={startMonthTarget?.isReschedule ?? false}
        isSubmitting={toggleMutation.isPending}
        onConfirm={handleStartMonthConfirm}
      />

      {isAdminView ? (
        <CheckInMarkAttendanceDialog
          open={markTarget !== null}
          onOpenChange={(open) => {
            if (!open) setMarkTarget(null);
          }}
          employee={markTarget ? { id: markTarget.employeeId, name: markTarget.employeeName } : null}
          projectId={selectedProjectId}
          projectName={selectedProject?.name}
        />
      ) : null}
    </main>
  );
}
