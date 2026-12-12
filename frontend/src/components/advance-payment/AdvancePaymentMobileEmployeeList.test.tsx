import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FlexPayEmployeeListItem } from "@/types/api/advance-payment.types";
import { AdvancePaymentMobileEmployeeList } from "./AdvancePaymentMobileEmployeeList";

vi.mock("@/components/advance-payment/table-config", () => ({
  renderAdvanceToggle: (emp: FlexPayEmployeeListItem) => (
    <button type="button" aria-label={`Bật tắt ứng lương ${emp.fullname}`}>
      Toggle
    </button>
  ),
}));

const makeEmployee = (
  overrides: Partial<FlexPayEmployeeListItem> = {},
): FlexPayEmployeeListItem => ({
  employeeId: 1,
  fullname: "Lê Thị Sáng",
  cccd: "045307003260",
  username: "lethisang",
  bank: null,
  project: {
    id: 10,
    name: "Dự án LGD",
    code: "LGD",
    advance_request_enabled: true,
  },
  forMonth: "2026-12",
  maxAdvanceAmount: 3_000_000,
  utilizedAmount: 500_000,
  availableAmount: 2_500_000,
  totalFeeGenerated: 10_000,
  pendingAmount: 0,
  completedRequestsCount: 1,
  pendingRequestsCount: 0,
  ...overrides,
});

describe("AdvancePaymentMobileEmployeeList", () => {
  it("shows plain empty state only when there is no active search and not loading", () => {
    render(
      <AdvancePaymentMobileEmployeeList
        employees={[]}
        onEmployeePress={vi.fn()}
      />,
    );

    expect(screen.getByText("Chưa có dữ liệu")).toBeInTheDocument();
    expect(
      screen.getByText("Vui lòng nhập danh sách nhân viên"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Không tìm thấy nhân viên nào"),
    ).not.toBeInTheDocument();
  });

  it("shows search empty state with the exact message when a non-empty search settles with zero rows", () => {
    render(
      <AdvancePaymentMobileEmployeeList
        employees={[]}
        onEmployeePress={vi.fn()}
        searchTerm="zzzzqq"
        isSearching={false}
        resultCount={0}
      />,
    );

    expect(screen.getByText('0 kết quả cho "zzzzqq"')).toBeInTheDocument();
    expect(screen.getByText("Không tìm thấy nhân viên nào")).toBeInTheDocument();
    expect(
      screen.getByText('Không có nhân viên nào khớp với "zzzzqq"'),
    ).toBeInTheDocument();
    expect(screen.queryByText("Chưa có dữ liệu")).not.toBeInTheDocument();
  });

  it("shows searching indicator and result count without plain empty state while searching with zero interim rows", () => {
    render(
      <AdvancePaymentMobileEmployeeList
        employees={[]}
        onEmployeePress={vi.fn()}
        searchTerm="zzzzqq"
        isSearching={true}
        resultCount={0}
      />,
    );

    expect(screen.getByText('0 kết quả cho "zzzzqq"')).toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(screen.queryByText("Chưa có dữ liệu")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Không tìm thấy nhân viên nào"),
    ).not.toBeInTheDocument();
  });

  it("shows matching rows, result count, searching indicator, and preserves the advance toggle", () => {
    const emp = makeEmployee();

    render(
      <AdvancePaymentMobileEmployeeList
        employees={[emp]}
        onEmployeePress={vi.fn()}
        searchTerm="le thi sang"
        isSearching={true}
        resultCount={1}
      />,
    );

    expect(screen.getByText('1 kết quả cho "le thi sang"')).toBeInTheDocument();
    expect(screen.getByText("Đang tìm…")).toBeInTheDocument();
    expect(screen.getByText("Lê Thị Sáng")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Bật tắt ứng lương Lê Thị Sáng" }),
    ).toBeInTheDocument();
  });

  it("uses server pagination totalRecords for the settled result count line", () => {
    const emp = makeEmployee();

    render(
      <AdvancePaymentMobileEmployeeList
        employees={[emp]}
        onEmployeePress={vi.fn()}
        searchTerm="le"
        isSearching={false}
        pagination={{ page: 1, pageSize: 20, totalPages: 1, totalRecords: 12 }}
      />,
    );

    expect(screen.getByText('12 kết quả cho "le"')).toBeInTheDocument();
    expect(screen.queryByText("Đang tìm…")).not.toBeInTheDocument();
  });
});
