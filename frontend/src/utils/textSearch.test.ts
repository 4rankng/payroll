import { describe, expect, it } from "vitest";
import {
  filterEmployeesBySearch,
  matchesSearchFields,
  normalizeSearchText,
  resolveSearchListState,
} from "./textSearch";

interface SampleEmployee {
  id: number;
  fullname: string;
  cccd: string;
  mobile?: string;
}

const SAMPLE_EMPLOYEES: SampleEmployee[] = [
  { id: 1, fullname: "Lê Thị Sáng", cccd: "045307003260", mobile: "0912345678" },
  { id: 2, fullname: "Nguyễn Văn Minh", cccd: "001095001122", mobile: "0987654321" },
  { id: 3, fullname: "Đỗ Hoàng Nam", cccd: "079200004455", mobile: "0903334455" },
];

describe("textSearch helpers", () => {
  it("normalizes Vietnamese diacritics, Đ/đ, casing, and outer whitespace", () => {
    expect(normalizeSearchText("  Lê Thị Sáng  ")).toBe("le thi sang");
    expect(normalizeSearchText("Đỗ Hoàng Nam")).toBe("do hoang nam");
    expect(normalizeSearchText(undefined)).toBe("");
  });

  it("matches only fullname and cccd (same fields as server, excluding mobile)", () => {
    expect(filterEmployeesBySearch(SAMPLE_EMPLOYEES, "le thi sang")).toEqual([
      SAMPLE_EMPLOYEES[0],
    ]);
    expect(filterEmployeesBySearch(SAMPLE_EMPLOYEES, "do hoang")).toEqual([
      SAMPLE_EMPLOYEES[2],
    ]);
    expect(filterEmployeesBySearch(SAMPLE_EMPLOYEES, "001095")).toEqual([
      SAMPLE_EMPLOYEES[1],
    ]);
    // Server SQL only matches fullname and cccd, never mobile.
    expect(filterEmployeesBySearch(SAMPLE_EMPLOYEES, "090333")).toEqual([]);
    expect(filterEmployeesBySearch(SAMPLE_EMPLOYEES, "   ")).toEqual(
      SAMPLE_EMPLOYEES,
    );
    expect(filterEmployeesBySearch(SAMPLE_EMPLOYEES, "zzzzqq")).toEqual([]);
  });

  it("filters client-side immediately while debounce is pending", () => {
    const state = resolveSearchListState({
      serverItems: SAMPLE_EMPLOYEES,
      cachedBaseItems: SAMPLE_EMPLOYEES,
      getKey: (emp) => String(emp.id),
      liveSearch: "le thi sang",
      committedSearch: "",
      isLoading: false,
      isFetching: false,
      isPlaceholderData: false,
      serverTotalRecords: 3,
      matchesItem: (emp, query) =>
        matchesSearchFields(query, [emp.fullname, emp.cccd]),
    });

    expect(state.items).toEqual([SAMPLE_EMPLOYEES[0]]);
    expect(state.hasActiveSearch).toBe(true);
    expect(state.isSearching).toBe(true);
    expect(state.isInterim).toBe(true);
    expect(state.resultCount).toBe(1);
    expect(state.searchTerm).toBe("le thi sang");
  });

  it("keeps non-matching placeholder rows hidden while the server fetch is paused", () => {
    const state = resolveSearchListState({
      serverItems: SAMPLE_EMPLOYEES,
      cachedBaseItems: SAMPLE_EMPLOYEES,
      getKey: (emp) => String(emp.id),
      liveSearch: "le thi sang",
      committedSearch: "le thi sang",
      isLoading: false,
      isFetching: true,
      isPlaceholderData: true,
      serverTotalRecords: 3,
      matchesItem: (emp, query) =>
        matchesSearchFields(query, [emp.fullname, emp.cccd]),
    });

    expect(state.items).toEqual([SAMPLE_EMPLOYEES[0]]);
    expect(state.isSearching).toBe(true);
    expect(state.isInterim).toBe(true);
    expect(state.resultCount).toBe(1);
  });

  it("uses the authoritative server response once settled", () => {
    const serverOnlyMatch: SampleEmployee = {
      id: 99,
      fullname: "Lê Thị Sáng (Trang 2)",
      cccd: "099999999999",
    };

    const state = resolveSearchListState({
      serverItems: [serverOnlyMatch],
      cachedBaseItems: SAMPLE_EMPLOYEES,
      getKey: (emp) => String(emp.id),
      liveSearch: "le",
      committedSearch: "le",
      isLoading: false,
      isFetching: false,
      isPlaceholderData: false,
      serverTotalRecords: 12,
      matchesItem: (emp, query) =>
        matchesSearchFields(query, [emp.fullname, emp.cccd]),
    });

    expect(state.items).toEqual([serverOnlyMatch]);
    expect(state.isSearching).toBe(false);
    expect(state.isInterim).toBe(false);
    expect(state.resultCount).toBe(12);
  });

  it("restores cached unfiltered rows immediately when clearing search while refetching placeholder data", () => {
    const state = resolveSearchListState({
      serverItems: [SAMPLE_EMPLOYEES[0]],
      cachedBaseItems: SAMPLE_EMPLOYEES,
      getKey: (emp) => String(emp.id),
      liveSearch: "",
      committedSearch: "",
      isLoading: false,
      isFetching: true,
      isPlaceholderData: true,
      serverTotalRecords: 1,
      matchesItem: (emp, query) =>
        matchesSearchFields(query, [emp.fullname, emp.cccd]),
    });

    expect(state.items).toEqual(SAMPLE_EMPLOYEES);
    expect(state.hasActiveSearch).toBe(false);
    expect(state.isSearching).toBe(false);
  });

  it("does not return interim matches for fields the server does not search", () => {
    const state = resolveSearchListState({
      serverItems: SAMPLE_EMPLOYEES,
      cachedBaseItems: SAMPLE_EMPLOYEES,
      getKey: (emp) => String(emp.id),
      liveSearch: "0912345678",
      committedSearch: "",
      isLoading: false,
      isFetching: false,
      isPlaceholderData: false,
      serverTotalRecords: 3,
      matchesItem: (emp, query) =>
        matchesSearchFields(query, [emp.fullname, emp.cccd]),
    });

    expect(state.items).toEqual([]);
    expect(state.hasActiveSearch).toBe(true);
    expect(state.isSearching).toBe(true);
    expect(state.resultCount).toBe(0);
  });
});
