import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdvancePaymentFilters,
  AdvancePaymentListItem,
} from "@/types/api/advance-payment.types";
import AdvancePaymentsPageMobile from "./index";

const mocks = vi.hoisted(() => ({
  getAdvancePayments: vi.fn(),
  getAdvancePaymentSummary: vi.fn(),
  getFlexPayEmployees: vi.fn(),
  getAvailableMonths: vi.fn(),
}));

vi.mock("@/services/api/advance-payment.service", () => ({
  advancePaymentService: {
    getAdvancePayments: (...args: unknown[]) => mocks.getAdvancePayments(...args),
    getAdvancePaymentSummary: (...args: unknown[]) =>
      mocks.getAdvancePaymentSummary(...args),
    getFlexPayEmployees: (...args: unknown[]) => mocks.getFlexPayEmployees(...args),
    getAvailableMonths: (...args: unknown[]) => mocks.getAvailableMonths(...args),
    exportFlexPayEmployees: vi.fn(),
    cancelAdvancePayment: vi.fn(),
    retryDisbursement: vi.fn(),
    getDisbursementStatus: vi.fn(),
  },
}));

vi.mock("@/contexts", () => ({
  useAuth: () => ({ user: { id: 1, role: "admin", fullname: "Admin" } }),
}));

vi.mock("@/hooks/api/useSettings", () => ({
  useSettingByKey: () => ({ data: undefined }),
}));

vi.mock("@/hooks/advance-payment/useAdminAttendancePage", () => ({
  useAdminAttendancePage: () => ({
    filters: { status: "all" },
    attendances: [],
    totalRecords: 0,
    isLoading: false,
    pagination: null,
    handleStatusChange: vi.fn(),
    handlePageChange: vi.fn(),
  }),
}));

vi.mock("@/hooks/api/useAdminAttendance", () => ({
  useApproveAttendance: () => ({ mutate: vi.fn(), isPending: false }),
  useRejectAttendance: () => ({ mutate: vi.fn(), isPending: false }),
  useCreditAttendanceQuota: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/transactions/useSendPayrollReportEmail", () => ({
  useSendPayrollReportEmail: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/components/disbursement/WalletBalanceCard", () => ({
  WalletBalanceCard: () => null,
}));
vi.mock("@/components/advance-payment/ImportPayrollDialog", () => ({
  ImportPayrollDialog: () => null,
}));
vi.mock("@/components/advance-payment/FlexibleEmployeeListUploadDialog", () => ({
  FlexibleEmployeeListUploadDialog: () => null,
}));
vi.mock("@/components/advance-payment/AdvancePaymentResultUploadDialog", () => ({
  AdvancePaymentResultUploadDialog: () => null,
}));
vi.mock("@/components/advance-payment/AdvancePaymentTransferDialog", () => ({
  AdvancePaymentTransferDialog: () => null,
}));
vi.mock("@/components/advance-payment/StatementDialog", () => ({
  StatementDialog: () => null,
}));
vi.mock("@/components/advance-payment/FileHistorySheet", () => ({
  FileHistorySheet: () => null,
}));
vi.mock("@/components/timesheet/PayrollReportEmailDialog", () => ({
  PayrollReportEmailDialog: () => null,
}));
vi.mock("@/components/attendance/AttendanceMapDialog", () => ({
  AttendanceMapDialog: () => null,
}));
vi.mock("@/components/attendance/AdminCreateCheckInDialog", () => ({
  AdminCreateCheckInDialog: () => null,
}));
vi.mock("@/components/attendance/AttendanceReviewDialogs", () => ({
  AttendanceReviewDialogs: () => null,
}));

const REQUESTS: AdvancePaymentListItem[] = [
  {
    id: 101,
    employeeId: 1,
    employeeName: "Lê Thị Sáng",
    employeeCCCD: "045307003260",
    projectId: 1,
    projectCode: "LGD",
    projectName: "LGD",
    requestAmount: 1_000_000,
    fee: 20_000,
    netAmount: 980_000,
    status: "COMPLETED",
    createdAt: "2026-12-05T09:00:00Z",
  },
  {
    id: 102,
    employeeId: 2,
    employeeName: "Nguyễn Văn An",
    employeeCCCD: "001200001111",
    projectId: 1,
    projectCode: "LGD",
    projectName: "LGD",
    requestAmount: 500_000,
    fee: 10_000,
    netAmount: 490_000,
    status: "PENDING",
    createdAt: "2026-12-06T09:00:00Z",
  },
];

async function flushQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("AdvancePaymentsPageMobile requests search sweep", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.getAdvancePaymentSummary.mockResolvedValue({
      data: {
        totalRequests: 2,
        totalPending: 1,
        totalPaid: 1,
        totalFailed: 0,
        totalCancelled: 0,
        totalAmount: 1_500_000,
        totalPaidAmount: 1_000_000,
        totalPendingAmount: 500_000,
        totalFailedAmount: 0,
        totalCancelledAmount: 0,
        totalFeeEarned: 20_000,
        totalFeeEarnedAllTime: 20_000,
        feePercentage: 2,
        avgFeePerRequest: 20_000,
        avgFeePerEmployee: 20_000,
        successRate: 50,
      },
    });
    mocks.getFlexPayEmployees.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 20, totalPages: 0, totalRecords: 0 },
    });
    mocks.getAvailableMonths.mockResolvedValue({ data: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("filters requests immediately on keystroke, handles paused placeholderData fetches, shows search empty state, and restores on clear", async () => {
    let resolveSearch:
      | ((value: {
          data: AdvancePaymentListItem[];
          pagination: {
            page: number;
            pageSize: number;
            totalPages: number;
            totalRecords: number;
          };
        }) => void)
      | undefined;

    mocks.getAdvancePayments.mockImplementation(
      (filters?: AdvancePaymentFilters) => {
        if (filters?.search === "le thi sang") {
          return new Promise((resolve) => {
            resolveSearch = resolve;
          });
        }
        if (filters?.search === "zzzzqq") {
          return Promise.resolve({
            data: [],
            pagination: { page: 1, pageSize: 20, totalPages: 0, totalRecords: 0 },
          });
        }
        return Promise.resolve({
          data: REQUESTS,
          pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 2 },
        });
      },
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          placeholderData: (previousData: unknown) => previousData,
        },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin/advance-payments"]}>
          <AdvancePaymentsPageMobile />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await flushQueries();

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.getByText("Nguyễn Văn An")).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("Tìm tên hoặc CCCD...");
    fireEvent.change(searchInput, { target: { value: "le thi sang" } });

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Văn An")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(screen.getByText('1 kết quả cho "le thi sang"')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(resolveSearch).toBeDefined();
    expect(screen.queryByText("Nguyễn Văn An")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();

    await act(async () => {
      resolveSearch?.({
        data: [REQUESTS[0]],
        pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 1 },
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();

    // Nonsense search shows search empty state instead of "Chưa có yêu cầu nào".
    fireEvent.change(searchInput, { target: { value: "zzzzqq" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    await flushQueries();
    expect(screen.getByText("Không tìm thấy yêu cầu nào")).toBeInTheDocument();
    expect(
      screen.getByText('Không có yêu cầu nào khớp với "zzzzqq"'),
    ).toBeInTheDocument();
    expect(screen.queryByText("Chưa có yêu cầu nào")).not.toBeInTheDocument();

    // Clear button restores full list.
    fireEvent.click(screen.getByRole("button", { name: "Xóa tìm kiếm" }));
    await flushQueries();

    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.getByText("Nguyễn Văn An")).toBeInTheDocument();
  });

  it("matches only employeeName and employeeCCCD (same fields as server) during interim search", async () => {
    mocks.getAdvancePayments.mockImplementation(
      (filters?: AdvancePaymentFilters) => {
        if (filters?.search === "045307003260") {
          return Promise.resolve({
            data: [REQUESTS[0]],
            pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 1 },
          });
        }
        if (filters?.search === "LGD") {
          return Promise.resolve({
            data: [],
            pagination: { page: 1, pageSize: 20, totalPages: 0, totalRecords: 0 },
          });
        }
        return Promise.resolve({
          data: REQUESTS,
          pagination: { page: 1, pageSize: 20, totalPages: 1, totalRecords: 2 },
        });
      },
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          placeholderData: (previousData: unknown) => previousData,
        },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin/advance-payments"]}>
          <AdvancePaymentsPageMobile />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await flushQueries();

    const searchInput = screen.getByPlaceholderText("Tìm tên hoặc CCCD...");

    // CCCD matches immediately because server searches e.fullname OR e.cccd.
    fireEvent.change(searchInput, { target: { value: "045307003260" } });
    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Văn An")).not.toBeInTheDocument();
    expect(screen.getByText('1 kết quả cho "045307003260"')).toBeInTheDocument();

    // Project name/code is NOT searched by the server, so it must NOT flash interim rows.
    fireEvent.change(searchInput, { target: { value: "LGD" } });
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Văn An")).not.toBeInTheDocument();
    expect(screen.getByText('0 kết quả cho "LGD"')).toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    await flushQueries();

    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
    expect(screen.getByText("Không tìm thấy yêu cầu nào")).toBeInTheDocument();
    expect(
      screen.getByText('Không có yêu cầu nào khớp với "LGD"'),
    ).toBeInTheDocument();
  });
});
