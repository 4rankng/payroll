import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { getDefaultAdvanceMonth } from "@/utils/advancePaymentHelpers";
import { useSettingByKey } from "@/hooks/api/useSettings";
import {
  useAdvancePayments,
  useAdvancePaymentSummary,
  useAdminCancelAdvancePayment,
  useRetryDisbursement,
  useFlexPayEmployees,
  useExportFlexPayEmployees,
  useAvailableMonths,
} from "@/hooks/api/useAdvancePayments";
import type { StatItem } from "@/components/shared/GroupedStatCard";
import { formatCurrency } from "@/utils/formatters";
import {
  matchesSearchFields,
  resolveSearchListState,
} from "@/utils/textSearch";
import type {
  AdvancePaymentFilters,
  AdvancePaymentListItem,
  AdvancePaymentRequestStatus,
  FlexPayEmployeeFilters,
  FlexPayEmployeeListItem,
} from "@/types/api/advance-payment.types";

export function useAdvancePaymentsPage(_options?: { employeesTabActive?: boolean }) {
  const [filters, setFilters] = useState<AdvancePaymentFilters>({
    page: 1,
    pageSize: 20,
  });
  // Opens on the heuristic default immediately; once the configured window-open
  // day arrives (an early window e.g. day 7 makes current-month requests land
  // before day 10), re-default once — unless the admin already chose a month.
  const { data: windowOpenDaySetting } = useSettingByKey(
    "self_check_in_advance_window_open_day",
  );
  const [selectedMonth, setSelectedMonthRaw] = useState<string>(getDefaultAdvanceMonth());
  const monthTouchedRef = useRef(false);
  const setSelectedMonth = useCallback((month: string) => {
    monthTouchedRef.current = true;
    setSelectedMonthRaw(month);
  }, []);
  const configuredWindowDay = windowOpenDaySetting?.value
    ? Number.parseInt(windowOpenDaySetting.value, 10)
    : Number.NaN;
  useEffect(() => {
    if (Number.isNaN(configuredWindowDay) || monthTouchedRef.current) return;
    setSelectedMonthRaw(getDefaultAdvanceMonth(new Date(), configuredWindowDay));
  }, [configuredWindowDay]);
  const [flexPayFilters, setFlexPayFilters] = useState<FlexPayEmployeeFilters>({
    page: 1,
    pageSize: 20,
    sortBy: "max_advance_amount",
    sortOrder: "DESC",
    forMonth: selectedMonth,
  });
  const [searchInput, setSearchInput] = useState("");
  const [flexPaySearchInput, setFlexPaySearchInput] = useState("");
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flexPaySearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);


  const [cancelConfirmId, setCancelConfirmId] = useState<number | null>(null);

  const requestsQuery = useAdvancePayments(filters);
  const requestsResponse = requestsQuery.data;
  const { data: summary, isLoading: summaryLoading } =
    useAdvancePaymentSummary({ forMonth: selectedMonth === "all" ? undefined : selectedMonth });
  const flexPayQuery = useFlexPayEmployees(flexPayFilters);
  const flexPayResponse = flexPayQuery.data;
  const { data: availableMonthsData } = useAvailableMonths();

  const requests = useMemo(
    () =>
      Array.isArray(requestsResponse?.data)
        ? (requestsResponse.data as AdvancePaymentListItem[])
        : [],
    [requestsResponse],
  );
  const pagination = requestsResponse?.pagination;

  const flexPayEmployees = useMemo(
    () =>
      Array.isArray(flexPayResponse?.data)
        ? (flexPayResponse.data as FlexPayEmployeeListItem[])
        : [],
    [flexPayResponse],
  );
  const flexPayPagination = flexPayResponse?.pagination;
  const flexPayIsLoading = Boolean(flexPayQuery.isLoading);
  const flexPayIsFetching = Boolean(flexPayQuery.isFetching);
  const flexPayIsPlaceholderData = Boolean(flexPayQuery.isPlaceholderData);
  const requestsIsLoading = Boolean(requestsQuery.isLoading);
  const requestsIsFetching = Boolean(requestsQuery.isFetching);
  const requestsIsPlaceholderData = Boolean(requestsQuery.isPlaceholderData);

  const [cachedFlexPayPool, setCachedFlexPayPool] = useState<{
    month: string;
    items: FlexPayEmployeeListItem[];
  }>({ month: selectedMonth, items: [] });

  useEffect(() => {
    const hasCommittedSearch = Boolean((flexPayFilters.search ?? "").trim());
    setCachedFlexPayPool((prev) => {
      const isSettledUnfiltered =
        !hasCommittedSearch &&
        !flexPayIsLoading &&
        !flexPayIsPlaceholderData &&
        flexPayResponse !== undefined;

      if (prev.month !== selectedMonth) {
        return isSettledUnfiltered
          ? { month: selectedMonth, items: flexPayEmployees }
          : { month: selectedMonth, items: [] };
      }

      if (isSettledUnfiltered && prev.items !== flexPayEmployees) {
        return { month: selectedMonth, items: flexPayEmployees };
      }

      return prev;
    });
  }, [
    selectedMonth,
    flexPayFilters.search,
    flexPayIsLoading,
    flexPayIsPlaceholderData,
    flexPayResponse,
    flexPayEmployees,
  ]);

  const requestPoolKey = `${selectedMonth}::${filters.status ?? "all"}`;
  const [cachedRequestsPool, setCachedRequestsPool] = useState<{
    key: string;
    items: AdvancePaymentListItem[];
  }>({ key: requestPoolKey, items: [] });

  useEffect(() => {
    const hasCommittedSearch = Boolean((filters.search ?? "").trim());
    setCachedRequestsPool((prev) => {
      const isSettledUnfiltered =
        !hasCommittedSearch &&
        !requestsIsLoading &&
        !requestsIsPlaceholderData &&
        requestsResponse !== undefined;

      if (prev.key !== requestPoolKey) {
        return isSettledUnfiltered
          ? { key: requestPoolKey, items: requests }
          : { key: requestPoolKey, items: [] };
      }

      if (isSettledUnfiltered && prev.items !== requests) {
        return { key: requestPoolKey, items: requests };
      }

      return prev;
    });
  }, [
    requestPoolKey,
    filters.search,
    requestsIsLoading,
    requestsIsPlaceholderData,
    requestsResponse,
    requests,
  ]);

  const flexPaySearchState = useMemo(
    () =>
      resolveSearchListState({
        serverItems: flexPayEmployees,
        cachedBaseItems:
          cachedFlexPayPool.month === selectedMonth ? cachedFlexPayPool.items : [],
        getKey: (emp) => `${emp.employeeId}-${emp.project?.id ?? ""}`,
        liveSearch: flexPaySearchInput,
        committedSearch: flexPayFilters.search,
        isLoading: flexPayIsLoading,
        isFetching: flexPayIsFetching,
        isPlaceholderData: flexPayIsPlaceholderData,
        serverTotalRecords: flexPayPagination?.totalRecords,
        // Must match GetEmployeeAdvanceStats SQL (e.fullname LIKE ? OR e.cccd LIKE ?).
        matchesItem: (emp, query) =>
          matchesSearchFields(query, [emp.fullname, emp.cccd]),
      }),
    [
      flexPayEmployees,
      cachedFlexPayPool,
      selectedMonth,
      flexPaySearchInput,
      flexPayFilters.search,
      flexPayIsLoading,
      flexPayIsFetching,
      flexPayIsPlaceholderData,
      flexPayPagination?.totalRecords,
    ],
  );

  const requestsSearchState = useMemo(
    () =>
      resolveSearchListState({
        serverItems: requests,
        cachedBaseItems:
          cachedRequestsPool.key === requestPoolKey ? cachedRequestsPool.items : [],
        getKey: (req) => String(req.id),
        liveSearch: searchInput,
        committedSearch: filters.search,
        isLoading: requestsIsLoading,
        isFetching: requestsIsFetching,
        isPlaceholderData: requestsIsPlaceholderData,
        serverTotalRecords: pagination?.totalRecords,
        // Must match AdvancePaymentRequestRepository.applyFilters SQL
        // (e.fullname LIKE ? OR e.cccd LIKE ?).
        matchesItem: (req, query) =>
          matchesSearchFields(query, [req.employeeName, req.employeeCCCD]),
      }),
    [
      requests,
      cachedRequestsPool,
      requestPoolKey,
      searchInput,
      filters.search,
      requestsIsLoading,
      requestsIsFetching,
      requestsIsPlaceholderData,
      pagination?.totalRecords,
    ],
  );
  const flexPayMonth = selectedMonth;
  const availableMonths = useMemo(
    () => Array.isArray(availableMonthsData?.data) ? availableMonthsData.data : [],
    [availableMonthsData],
  );

  useEffect(() => {
    setFlexPayFilters((prev) => ({
      ...prev,
      forMonth: selectedMonth,
      page: 1,
    }));
  }, [selectedMonth]);

  useEffect(() => {
    setFilters((prev) => {
      const newFilters = { ...prev, page: 1 };
      delete newFilters.fromDate;
      delete newFilters.toDate;
      if (selectedMonth !== "all") {
        newFilters.forMonth = selectedMonth;
      } else {
        delete newFilters.forMonth;
      }
      return newFilters;
    });
  }, [selectedMonth]);

  const cancelMutation = useAdminCancelAdvancePayment();
  const [pollingIds, setPollingIds] = useState<Set<number>>(new Set());
  const retryMutation = useRetryDisbursement({
    onPollingChange: (id, isPolling) => {
      setPollingIds((prev) => {
        const next = new Set(prev);
        if (isPolling) next.add(id);
        else next.delete(id);
        return next;
      });
    },
  });
  const exportFlexPayMutation = useExportFlexPayEmployees();

  const statusCounts = useMemo(() => {
    if (!summary?.data) return undefined;
    const d = summary.data;
    return {
      all: d.totalRequests,
      pending: d.totalPending,
      completed: d.totalPaid,
      failed: d.totalFailed,
      cancelled: d.totalCancelled,
    };
  }, [summary]);

  const overviewStats = useMemo<StatItem[]>(() => {
    if (!summary?.data) return [];
    const d = summary.data;
    return [
      { label: "Tổng yêu cầu", value: d.totalRequests },
      { label: "Chờ xử lý", value: d.totalPending, variant: "accent" as const },
      { label: "Đã thanh toán", value: d.totalPaid },
      { label: "Đã hủy", value: d.totalCancelled },
    ];
  }, [summary]);

  const financeStats = useMemo<StatItem[]>(() => {
    if (!summary?.data) return [];
    const d = summary.data;
    return [
      { label: "Tổng yêu cầu", value: formatCurrency(d.totalAmount) },
      { label: "Đã trả", value: formatCurrency(d.totalPaidAmount) },
      { label: "Phí thu được", value: formatCurrency(d.totalFeeEarned) },
      { label: "Tổng phí thu", value: formatCurrency(d.totalFeeEarnedAllTime) },
    ];
  }, [summary]);

  const providerFees = useMemo(() => {
    if (!summary?.data) return { monthlyProviderFee: undefined, totalProviderFee: undefined };
    return {
      monthlyProviderFee: summary.data.totalProviderFee,
      totalProviderFee: summary.data.totalProviderFeeAllTime,
    };
  }, [summary]);

  const handleCancelRequest = useCallback(
    (id: number) => {
      setCancelConfirmId(id);
    },
    [],
  );

  const confirmCancelRequest = useCallback(() => {
    if (cancelConfirmId !== null) {
      cancelMutation.mutate(cancelConfirmId);
      setCancelConfirmId(null);
    }
  }, [cancelConfirmId, cancelMutation]);

  const dismissCancelConfirm = useCallback(() => {
    setCancelConfirmId(null);
  }, []);

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setSearchInput(value);
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
      searchTimerRef.current = setTimeout(
        () => setFilters((prev) => ({ ...prev, search: value, page: 1 })),
        300,
      );
    },
    [],
  );

  // String-based version for use with SearchBar / MobileSearchInput
  const handleSearch = useCallback((value: string) => {
    setSearchInput(value);
    setFilters((prev) => ({ ...prev, search: value || undefined, page: 1 }));
  }, []);

  const handleFlexPaySearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setFlexPaySearchInput(value);
      if (flexPaySearchTimerRef.current) clearTimeout(flexPaySearchTimerRef.current);
      flexPaySearchTimerRef.current = setTimeout(
        () => setFlexPayFilters((prev) => ({ ...prev, search: value, page: 1 })),
        300,
      );
    },
    [],
  );

  // String-based version for use with SearchBar / MobileSearchInput
  const handleFlexPaySearch = useCallback((value: string) => {
    setFlexPaySearchInput(value);
    setFlexPayFilters((prev) => ({ ...prev, search: value || undefined, page: 1 }));
  }, []);

  const handleStatusChange = useCallback((value: string) => {
    setFilters((prev) => ({
      ...prev,
      status:
        value === "all" ? undefined : (value as AdvancePaymentRequestStatus),
      page: 1,
    }));
  }, []);

  const handlePageChange = useCallback((page: number) => {
    setFilters((prev) => ({ ...prev, page }));
  }, []);

  const handlePageSizeChange = useCallback((pageSize: number) => {
    setFilters((prev) => ({ ...prev, pageSize, page: 1 }));
  }, []);

  const handleFlexPaySort = useCallback((sortBy: string) => {
    setFlexPayFilters((prev) => ({
      ...prev,
      sortBy,
      sortOrder: prev.sortBy === sortBy && prev.sortOrder === "DESC" ? "ASC" : "DESC",
      page: 1,
    }));
  }, []);

  const handleFlexPayPageChange = useCallback((page: number) => {
    setFlexPayFilters((prev) => ({ ...prev, page }));
  }, []);

  const handleFlexPayPageSizeChange = useCallback((pageSize: number) => {
    setFlexPayFilters((prev) => ({ ...prev, pageSize, page: 1 }));
  }, []);

  const handleFlexPayRowClick = useCallback(
    (
      row: import("@/types/api/advance-payment.types").FlexPayEmployeeListItem,
    ) => {
      setSearchInput(row.cccd);
      setFilters((prev) => ({ ...prev, search: row.cccd, page: 1 }));
    },
    [],
  );

  const handleExportFlexPayEmployees = useCallback(() => {
    exportFlexPayMutation.mutate({ forMonth: flexPayMonth });
  }, [exportFlexPayMutation, flexPayMonth]);

  return {
    filters,
    setFilters,
    flexPayFilters,
    searchInput,
    setSearchInput,
    flexPaySearchInput,
    setFlexPaySearchInput,
    selectedMonth,
    setSelectedMonth,
    requests,
    requestsIsLoading,
    requestsIsFetching,
    requestsIsPlaceholderData,
    requestsSearchState,
    pagination,
    flexPayEmployees,
    flexPayIsLoading,
    flexPayIsFetching,
    flexPayIsPlaceholderData,
    flexPaySearchState,
    flexPayPagination,
    flexPayMonth,
    availableMonths,
    selectedViewMonth: selectedMonth,
    setSelectedViewMonth: setSelectedMonth,
    summary,
    summaryLoading,
    statusCounts,
    overviewStats,
    financeStats,
    providerFees,
    cancelMutation,
    cancelConfirmId,
    retryMutation,
    pollingIds,
    exportFlexPayMutation,
    handleCancelRequest,
    confirmCancelRequest,
    dismissCancelConfirm,
    handleSearchChange,
    handleSearch,
    handleFlexPaySearchChange,
    handleFlexPaySearch,
    handleStatusChange,
    handlePageChange,
    handlePageSizeChange,
    handleFlexPayPageChange,
    handleFlexPayPageSizeChange,
    handleFlexPayRowClick,
    handleFlexPaySort,
    handleExportFlexPayEmployees,
  };
}
