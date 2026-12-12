import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CheckInConfigurationEmployee,
  CheckInConfigurationParams,
  CheckInConfigurationResponse,
} from "@/types/api/project-employee.types";
import CheckInSettingsPage from "./CheckInSettingsPage";

const mocks = vi.hoisted(() => ({
  getCheckInConfigurableProjects: vi.fn(),
  getCheckInConfiguration: vi.fn(),
}));

vi.mock("@/services/api/project-employee.service", () => ({
  projectEmployeeService: {
    getCheckInConfigurableProjects: (...args: unknown[]) =>
      mocks.getCheckInConfigurableProjects(...args),
    getCheckInConfiguration: (...args: unknown[]) =>
      mocks.getCheckInConfiguration(...args),
    exportCheckInEmployees: vi.fn(),
    toggleCheckInEnabled: vi.fn(),
    disableInactiveCheckInEmployees: vi.fn(),
    disablePendingCheckInEmployees: vi.fn(),
  },
}));

vi.mock("@/hooks/api/useAdminAttendance", () => ({
  useAdminAttendances: () => ({ data: undefined, isLoading: false, error: null }),
  useAdminCheckInShifts: () => ({ data: undefined, isLoading: false, error: null }),
  useAdminCreateCheckIn: () => ({ isPending: false, mutate: vi.fn() }),
  useApproveAttendance: () => ({ isPending: false, mutate: vi.fn() }),
}));

const PAGE_1_EMPLOYEES: CheckInConfigurationEmployee[] = [
  {
    assignment_id: 1,
    project_id: 7,
    employee_id: 101,
    employee_name: "Nguyễn Hoàng An",
    employee_cccd: "001201000101",
    employee_code: "NV-101",
    employee_mobile: "0912345678",
    check_in_enabled: true,
    pending_check_in_enable: false,
    attendance_count: 5,
    last_check_in_at: "2026-12-08T08:00:00+07:00",
  },
  {
    assignment_id: 2,
    project_id: 7,
    employee_id: 102,
    employee_name: "Lê Thị Sáng",
    employee_cccd: "045307003260",
    employee_code: "NV-102",
    employee_mobile: "0987654321",
    check_in_enabled: true,
    pending_check_in_enable: false,
    attendance_count: 2,
    last_check_in_at: "2026-12-07T08:00:00+07:00",
  },
];

const PAGE_2_EMPLOYEES: CheckInConfigurationEmployee[] = [
  {
    assignment_id: 3,
    project_id: 7,
    employee_id: 103,
    employee_name: "Đỗ Eva Minh",
    employee_cccd: "079200004455",
    employee_code: "EVA-003",
    employee_mobile: "0903334455",
    check_in_enabled: true,
    pending_check_in_enable: false,
    attendance_count: 1,
    last_check_in_at: "2026-12-06T08:00:00+07:00",
  },
];

const SERVER_ONLY_EVA: CheckInConfigurationEmployee = {
  assignment_id: 99,
  project_id: 7,
  employee_id: 199,
  employee_name: "Trần Eva Hương",
  employee_cccd: "079200009999",
  employee_code: "EVA-099",
  employee_mobile: "0909998888",
  check_in_enabled: true,
  pending_check_in_enable: false,
  attendance_count: 3,
  last_check_in_at: "2026-12-09T08:00:00+07:00",
};

function makeResponse(
  employees: CheckInConfigurationEmployee[],
  page = 1,
  totalPages = 1,
  totalRecords = employees.length,
): CheckInConfigurationResponse {
  return {
    employees,
    summary: { enabled: 3, active: 3, inactive: 0, pending: 0 },
    month: "2026-12",
    pagination: { page, pageSize: 20, totalPages, totalRecords },
  };
}

function renderCheckInSettingsPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        // Mirrors frontend/src/App.tsx global placeholderData default.
        placeholderData: (previousData: unknown) => previousData,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/admin/advance-payments/check-in-settings"]}>
        <Routes>
          <Route
            path="/admin/advance-payments/check-in-settings"
            element={<CheckInSettingsPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function flushQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("CheckInSettingsPage search sweep", () => {
  let intersectionCallback: IntersectionObserverCallback;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();

    class IntersectionObserverMock implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = "0px";
      readonly thresholds = [0];
      disconnect = vi.fn();
      observe = vi.fn();
      takeRecords = vi.fn(() => []);
      unobserve = vi.fn();

      constructor(callback: IntersectionObserverCallback) {
        intersectionCallback = callback;
      }
    }
    vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);

    mocks.getCheckInConfigurableProjects.mockResolvedValue([
      { id: 7, name: "LGD", code: "LGD", status: "active", is_flexible: true },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("flattens loaded infinite pages, filters on first keystroke, holds matches during a paused placeholderData fetch, settles to server result, and restores on clear", async () => {
    let resolveEvaSearch: ((value: CheckInConfigurationResponse) => void) | undefined;
    let resolveClearRefetch: ((value: CheckInConfigurationResponse) => void) | undefined;
    let unfilteredCalls = 0;

    mocks.getCheckInConfiguration.mockImplementation(
      (_projectId: number, params: CheckInConfigurationParams) => {
        if (params.search === "eva") {
          return new Promise<CheckInConfigurationResponse>((resolve) => {
            resolveEvaSearch = resolve;
          });
        }
        if (params.page === 2) {
          return Promise.resolve(makeResponse(PAGE_2_EMPLOYEES, 2, 2, 3));
        }
        unfilteredCalls += 1;
        if (unfilteredCalls > 1) {
          return new Promise<CheckInConfigurationResponse>((resolve) => {
            resolveClearRefetch = resolve;
          });
        }
        return Promise.resolve(makeResponse(PAGE_1_EMPLOYEES, 1, 2, 3));
      },
    );

    renderCheckInSettingsPage();
    await flushQueries();
    await flushQueries();

    expect(screen.getByText("Nguyễn Hoàng An")).toBeInTheDocument();
    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();

    // Load page 2 via infinite scroll so both pages are in the loaded pool.
    act(() => {
      intersectionCallback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    await flushQueries();

    expect(screen.getByText("Đỗ Eva Minh")).toBeInTheDocument();

    const searchInput = screen.getByLabelText("Tìm kiếm nhân viên");
    expect(searchInput).toHaveClass("h-11", "text-base");

    // First keystroke filters immediately across all flattened pages before debounce fires.
    fireEvent.change(searchInput, { target: { value: "eva" } });

    expect(screen.getByText("Đỗ Eva Minh")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Hoàng An")).not.toBeInTheDocument();
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(screen.getByText('1 kết quả cho "eva"')).toBeInTheDocument();

    const clearButton = screen.getByRole("button", { name: "Xóa tìm kiếm" });
    expect(clearButton).toHaveClass("h-11", "w-11");

    // Advance past 300ms debounce: server fetch starts and stays paused while
    // global placeholderData still holds all previous unfiltered pages.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(resolveEvaSearch).toBeDefined();
    expect(screen.getByText("Đỗ Eva Minh")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Hoàng An")).not.toBeInTheDocument();
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();

    // Authoritative server response settles and replaces the interim list.
    await act(async () => {
      resolveEvaSearch?.(
        makeResponse([PAGE_2_EMPLOYEES[0], SERVER_ONLY_EVA], 1, 1, 2),
      );
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
    expect(screen.getByText('2 kết quả cho "eva"')).toBeInTheDocument();
    expect(screen.getByText("Đỗ Eva Minh")).toBeInTheDocument();
    expect(screen.getByText("Trần Eva Hương")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Hoàng An")).not.toBeInTheDocument();

    // Clearing restores the previously loaded unfiltered list immediately even
    // while the background refetch is still in flight.
    fireEvent.click(screen.getByRole("button", { name: "Xóa tìm kiếm" }));
    await flushQueries();

    expect(screen.getByText("Nguyễn Hoàng An")).toBeInTheDocument();
    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.getByText("Đỗ Eva Minh")).toBeInTheDocument();
    expect(screen.queryByText("Trần Eva Hương")).not.toBeInTheDocument();
    expect(screen.queryByText('2 kết quả cho "eva"')).not.toBeInTheDocument();
    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();

    // Settle background clear refetch cleanly.
    if (resolveClearRefetch) {
      await act(async () => {
        resolveClearRefetch?.(makeResponse(PAGE_1_EMPLOYEES, 1, 2, 3));
        await vi.advanceTimersByTimeAsync(0);
      });
    }
  });

  it("matches exact server search fields (employee_name, employee_cccd, employee_code) and excludes employee_mobile", async () => {
    mocks.getCheckInConfiguration.mockImplementation(
      (_projectId: number, params: CheckInConfigurationParams) => {
        if (params.search === "0912345678") {
          return Promise.resolve(makeResponse([], 1, 0, 0));
        }
        if (params.search === "NV-102") {
          return Promise.resolve(makeResponse([PAGE_1_EMPLOYEES[1]], 1, 1, 1));
        }
        if (params.search === "001201000101") {
          return Promise.resolve(makeResponse([PAGE_1_EMPLOYEES[0]], 1, 1, 1));
        }
        return Promise.resolve(makeResponse(PAGE_1_EMPLOYEES, 1, 1, 2));
      },
    );

    renderCheckInSettingsPage();
    await flushQueries();
    await flushQueries();

    const searchInput = screen.getByLabelText("Tìm kiếm nhân viên");

    // employee_code matches immediately.
    fireEvent.change(searchInput, { target: { value: "NV-102" } });
    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(screen.queryByText("Nguyễn Hoàng An")).not.toBeInTheDocument();
    expect(screen.getByText('1 kết quả cho "NV-102"')).toBeInTheDocument();

    // employee_cccd matches immediately.
    fireEvent.change(searchInput, { target: { value: "001201000101" } });
    expect(screen.getByText("Nguyễn Hoàng An")).toBeInTheDocument();
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();
    expect(screen.getByText('1 kết quả cho "001201000101"')).toBeInTheDocument();

    // employee_mobile is NOT searched by backend ProjectEmployeeFilters: must NOT flash interim rows.
    fireEvent.change(searchInput, { target: { value: "0912345678" } });
    expect(screen.queryByText("Nguyễn Hoàng An")).not.toBeInTheDocument();
    expect(screen.queryByText("Lê Thị Sáng")).not.toBeInTheDocument();
    expect(screen.getByText('0 kết quả cho "0912345678"')).toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(
      screen.queryByText("Không có nhân viên trong nhóm này"),
    ).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    await flushQueries();

    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
    expect(screen.getByText("Không tìm thấy nhân viên nào")).toBeInTheDocument();
    expect(
      screen.getByText('Không có nhân viên nào khớp với "0912345678"'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Không có nhân viên trong nhóm này"),
    ).not.toBeInTheDocument();
  });

  it("shows plain no-data empty state only when there is no active search", async () => {
    mocks.getCheckInConfiguration.mockResolvedValue(makeResponse([], 1, 0, 0));

    renderCheckInSettingsPage();
    await flushQueries();
    await flushQueries();

    expect(
      screen.getByText("Không có nhân viên trong nhóm này"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Chọn nhóm khác để tiếp tục quản lý."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Không tìm thấy nhân viên nào"),
    ).not.toBeInTheDocument();
  });
});
