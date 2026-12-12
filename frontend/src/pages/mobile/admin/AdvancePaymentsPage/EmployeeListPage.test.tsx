import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AvailableMonth,
  FlexPayEmployeeFilters,
  FlexPayEmployeeListItem,
} from "@/types/api/advance-payment.types";
import EmployeeListPage from "./EmployeeListPage";

const mocks = vi.hoisted(() => ({
  getFlexPayEmployees: vi.fn(),
  getAvailableMonths: vi.fn(),
  getAdvancePayments: vi.fn(),
  getAdvancePaymentSummary: vi.fn(),
}));

vi.mock("@/services/api/advance-payment.service", () => ({
  advancePaymentService: {
    getFlexPayEmployees: (...args: unknown[]) => mocks.getFlexPayEmployees(...args),
    getAvailableMonths: (...args: unknown[]) => mocks.getAvailableMonths(...args),
    getAdvancePayments: (...args: unknown[]) => mocks.getAdvancePayments(...args),
    getAdvancePaymentSummary: (...args: unknown[]) =>
      mocks.getAdvancePaymentSummary(...args),
    exportFlexPayEmployees: vi.fn(),
    cancelAdvancePayment: vi.fn(),
    retryDisbursement: vi.fn(),
    getDisbursementStatus: vi.fn(),
  },
}));

vi.mock("@/hooks/api/useSettings", () => ({
  useSettingByKey: () => ({ data: undefined }),
}));

vi.mock("@/components/advance-payment/EmployeeDetailSheet", () => ({
  EmployeeDetailSheet: () => null,
}));

vi.mock("@/components/advance-payment/table-config", () => ({
  renderAdvanceToggle: (emp: FlexPayEmployeeListItem) => (
    <button type="button" aria-label={`Ứng lương ${emp.fullname}`}>
      Toggle
    </button>
  ),
}));

const EMPLOYEES: FlexPayEmployeeListItem[] = [
  {
    employeeId: 1,
    fullname: "Lê Thị Sáng",
    cccd: "045307003260",
    username: "lethisang",
    bank: null,
    project: { id: 1, name: "LGD", code: "LGD", advance_request_enabled: true },
    forMonth: "2026-12",
    maxAdvanceAmount: 2_000_000,
    utilizedAmount: 0,
    availableAmount: 2_000_000,
    totalFeeGenerated: 0,
    pendingAmount: 0,
    completedRequestsCount: 0,
    pendingRequestsCount: 0,
  },
  {
    employeeId: 2,
    fullname: "Nguyễn Văn An",
    cccd: "001200001111",
    username: "nguyenvanan",
    bank: null,
    project: { id: 1, name: "LGD", code: "LGD", advance_request_enabled: true },
    forMonth: "2026-12",
    maxAdvanceAmount: 3_000_000,
    utilizedAmount: 0,
    availableAmount: 3_000_000,
    totalFeeGenerated: 0,
    pendingAmount: 0,
    completedRequestsCount: 0,
    pendingRequestsCount: 0,
  },
  {
    employeeId: 3,
    fullname: "Trần Thị Bình",
    cccd: "079199002222",
    username: "tranthibinh",
    bank: null,
    project: { id: 1, name: "LGD", code: "LGD", advance_request_enabled: true },
    forMonth: "2026-12",
    maxAdvanceAmount: 1_500_000,
    utilizedAmount: 0,
    availableAmount: 1_500_000,
    totalFeeGenerated: 0,
    pendingAmount: 0,
    completedRequestsCount: 0,
    pendingRequestsCount: 0,
  },
];

const MONTHS: AvailableMonth[] = [
  { forMonth: "2026-12", employeeCount: 12 },
  { forMonth: "2026-11", employeeCount: 9 },
];

function createQueryClientWithGlobalPlaceholder() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        // Mirrors frontend/src/App.tsx global placeholderData default.
        placeholderData: (previousData: unknown) => previousData,
      },
    },
  });
}

function renderEmployeeListPage() {
  const queryClient = createQueryClientWithGlobalPlaceholder();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/admin/advance-payments/employees"]}>
        <EmployeeListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function flushQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("Mobile EmployeeListPage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.getAvailableMonths.mockResolvedValue({ data: MONTHS });
    mocks.getAdvancePayments.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 0 },
    });
    mocks.getAdvancePaymentSummary.mockResolvedValue({ data: undefined });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("filters immediately on first keystroke, holds matching rows during a paused fetch, replaces with server result, and restores on clear", async () => {
    let resolveSearchFetch:
      | ((value: {
          data: FlexPayEmployeeListItem[];
          pagination: {
            page: number;
            pageSize: number;
            totalPages: number;
            totalRecords: number;
          };
        }) => void)
      | undefined;

    mocks.getFlexPayEmployees.mockImplementation(
      (filters?: FlexPayEmployeeFilters) => {
        if (filters?.search === "le thi sang") {
          return new Promise((resolve) => {
            resolveSearchFetch = resolve;
          });
        }
        return Promise.resolve({
          data: EMPLOYEES,
          pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 3 },
        });
      },
    );

    renderEmployeeListPage();
    await flushQueries();

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.getByText("Nguyễn Văn An")).toBeInTheDocument();
    expect(screen.getByText("Trần Thị Bình")).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("Tìm tên hoặc CCCD...");

    // AC1: Typing filters IMMEDIATELY before the 300ms debounce commits.
    fireEvent.change(searchInput, { target: { value: "le thi sang" } });

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Văn An")).not.toBeInTheDocument();
    expect(screen.queryByText("Trần Thị Bình")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(screen.getByText('1 kết quả cho "le thi sang"')).toBeInTheDocument();

    // Advance past 300ms debounce — server fetch starts and stays PAUSED while
    // TanStack Query's global placeholderData still holds all 3 unfiltered rows.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(resolveSearchFetch).toBeDefined();
    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Văn An")).not.toBeInTheDocument();
    expect(screen.queryByText("Trần Thị Bình")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();

    // Server resolves with authoritative list.
    await act(async () => {
      resolveSearchFetch?.({
        data: [EMPLOYEES[0]],
        pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 1 },
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Văn An")).not.toBeInTheDocument();
    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
    expect(screen.getByText('1 kết quả cho "le thi sang"')).toBeInTheDocument();

    // Clearing via the X button restores the full list immediately.
    fireEvent.click(screen.getByRole("button", { name: "Xóa tìm kiếm" }));
    await flushQueries();

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.getByText("Nguyễn Văn An")).toBeInTheDocument();
    expect(screen.getByText("Trần Thị Bình")).toBeInTheDocument();
    expect(
      screen.queryByText('1 kết quả cho "le thi sang"'),
    ).not.toBeInTheDocument();
  });

  it("shows the exact search empty state for zero matches and plain empty state only when no search is active", async () => {
    mocks.getFlexPayEmployees.mockImplementation(
      (filters?: FlexPayEmployeeFilters) => {
        if (filters?.search === "zzzzqq") {
          return Promise.resolve({
            data: [],
            pagination: { page: 1, pageSize: 20, totalPages: 0, totalRecords: 0 },
          });
        }
        return Promise.resolve({
          data: EMPLOYEES,
          pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 3 },
        });
      },
    );

    renderEmployeeListPage();
    await flushQueries();

    const searchInput = screen.getByPlaceholderText("Tìm tên hoặc CCCD...");
    fireEvent.change(searchInput, { target: { value: "zzzzqq" } });

    // Stale rows disappear immediately while searching.
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(screen.queryByText("Chưa có dữ liệu")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    await flushQueries();
    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
    expect(screen.getByText('0 kết quả cho "zzzzqq"')).toBeInTheDocument();
    expect(screen.getByText("Không tìm thấy nhân viên nào")).toBeInTheDocument();
    expect(
      screen.getByText('Không có nhân viên nào khớp với "zzzzqq"'),
    ).toBeInTheDocument();
    expect(screen.queryByText("Chưa có dữ liệu")).not.toBeInTheDocument();
  });

  it("does not flash interim rows for phone numbers not matched by the server", async () => {
    const employeesWithMobile: Array<
      FlexPayEmployeeListItem & { mobile?: string }
    > = [
      { ...EMPLOYEES[0], mobile: "0912345678" },
      { ...EMPLOYEES[1], mobile: "0987654321" },
    ];

    let resolvePhoneSearch:
      | ((value: {
          data: FlexPayEmployeeListItem[];
          pagination: {
            page: number;
            pageSize: number;
            totalPages: number;
            totalRecords: number;
          };
        }) => void)
      | undefined;

    mocks.getFlexPayEmployees.mockImplementation(
      (filters?: FlexPayEmployeeFilters) => {
        if (filters?.search === "0912345678") {
          return new Promise((resolve) => {
            resolvePhoneSearch = resolve;
          });
        }
        return Promise.resolve({
          data: employeesWithMobile,
          pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 2 },
        });
      },
    );

    renderEmployeeListPage();
    await flushQueries();

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("Tìm tên hoặc CCCD...");
    fireEvent.change(searchInput, { target: { value: "0912345678" } });

    // Server only searches fullname + cccd: phone number must NOT match interim.
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(screen.getByText('0 kết quả cho "0912345678"')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(resolvePhoneSearch).toBeDefined();
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();

    await act(async () => {
      resolvePhoneSearch?.({
        data: [],
        pagination: { page: 1, pageSize: 20, totalPages: 0, totalRecords: 0 },
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
    expect(screen.getByText("Không tìm thấy nhân viên nào")).toBeInTheDocument();
    expect(
      screen.getByText('Không có nhân viên nào khớp với "0912345678"'),
    ).toBeInTheDocument();
  });

  it("shows plain empty state when the month truly has no employees and search is empty", async () => {
    mocks.getFlexPayEmployees.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 20, totalPages: 0, totalRecords: 0 },
    });

    renderEmployeeListPage();
    await flushQueries();

    expect(screen.getByText("Chưa có dữ liệu")).toBeInTheDocument();
    expect(
      screen.getByText("Vui lòng nhập danh sách nhân viên"),
    ).toBeInTheDocument();
  });

  it("renders the two-row filter layout without line-clamp on the month select and keeps mobile touch/font floors", async () => {
    mocks.getFlexPayEmployees.mockResolvedValue({
      data: EMPLOYEES,
      pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 3 },
    });

    renderEmployeeListPage();
    await flushQueries();

    const monthTrigger = screen.getByRole("combobox", { name: "Tháng ứng lương" });
    const sortTrigger = screen.getByRole("combobox", {
      name: "Sắp xếp nhân viên",
    });
    const sortOrderButton = screen.getByRole("button", { name: "Giảm" });
    const searchInput = screen.getByPlaceholderText("Tìm tên hoặc CCCD...");

    // Row 1: full-width month trigger without line-clamp-1.
    expect(monthTrigger).toHaveClass("w-full", "min-h-11", "[&>span]:line-clamp-none");
    expect(monthTrigger.className).not.toContain("line-clamp-1");

    // Row 2: sort trigger (flex-1 min-w-0) + sort-order button (shrink-0 min-w-20) inside .console-filter-bar.
    const sortRow = sortTrigger.closest(".console-filter-bar");
    expect(sortRow).not.toBeNull();
    expect(sortRow?.contains(sortOrderButton)).toBe(true);
    expect(sortRow?.contains(monthTrigger)).toBe(false);
    expect(sortTrigger).toHaveClass("flex-1", "min-w-0", "min-h-11");
    expect(sortOrderButton).toHaveClass("shrink-0", "min-w-20", "h-11");

    // Search input stays 16px (text-base) + 44px height on mobile.
    expect(searchInput).toHaveClass("text-base", "h-11");
  });
});
