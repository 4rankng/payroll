import { normalizeVietnamese } from "@/utils/vietnameseNormalization";

export interface EmployeeSearchCandidate {
  fullname?: string | null;
  cccd?: string | null;
}

export interface SearchListResolutionParams<T> {
  serverItems: readonly T[];
  cachedBaseItems?: readonly T[];
  getKey: (item: T) => string;
  liveSearch: string;
  committedSearch?: string;
  isLoading: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
  serverTotalRecords?: number;
  matchesItem: (item: T, query: string) => boolean;
}

export interface SearchListResolution<T> {
  items: T[];
  searchTerm: string;
  hasActiveSearch: boolean;
  isSearching: boolean;
  isInterim: boolean;
  resultCount: number;
}

/**
 * Normalizes text for accent-insensitive, case-insensitive substring matching.
 * Uses NFD decomposition + combining-mark removal + Đ/đ folding via normalizeVietnamese.
 */
export function normalizeSearchText(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return normalizeVietnamese(value).trim();
}

/**
 * Checks whether any of the provided field values contains the normalized query.
 * Callers MUST pass the exact same fields that the backing server endpoint matches,
 * so interim client-side results never appear and then disappear once the server settles.
 */
export function matchesSearchFields(
  query: string,
  fields: ReadonlyArray<string | null | undefined>,
): boolean {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) {
    return true;
  }

  return fields.some((field) =>
    field ? normalizeSearchText(field).includes(normalizedQuery) : false,
  );
}

/**
 * Filters advance-payment employee rows using the exact fields matched by the server
 * (`GetEmployeeAdvanceStats`: `e.fullname LIKE ? OR e.cccd LIKE ?`).
 * Intentionally excludes `mobile` and other fields so interim matches agree with the server.
 */
export function filterEmployeesBySearch<T extends EmployeeSearchCandidate>(
  employees: readonly T[],
  query: string,
): T[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) {
    return [...employees];
  }
  return employees.filter((employee) =>
    matchesSearchFields(normalizedQuery, [employee.fullname, employee.cccd]),
  );
}

export function mergeUniqueByKey<T>(
  primary: readonly T[],
  fallback: readonly T[],
  getKey: (item: T) => string,
): T[] {
  if (fallback.length === 0) {
    return [...primary];
  }
  if (primary.length === 0) {
    return [...fallback];
  }

  const seen = new Set<string>();
  const merged: T[] = [];

  for (const item of primary) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }

  for (const item of fallback) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }

  return merged;
}

/**
 * Resolves the list shown during debounced + placeholderData-backed server search:
 * - While live input differs from committed search OR server query is loading/fetching/placeholder,
 *   filters the currently available rows client-side so non-matching rows never stay on screen.
 * - `matchesItem` MUST inspect the exact same fields as the backing server query so interim rows
 *   never flash in and disappear when the authoritative server response arrives.
 * - Once the authoritative server response for the committed term settles, renders serverItems directly.
 * - When search is cleared while the unfiltered query is still refetching placeholder data,
 *   restores cachedBaseItems immediately.
 */
export function resolveSearchListState<T>({
  serverItems,
  cachedBaseItems = [],
  getKey,
  liveSearch,
  committedSearch,
  isLoading,
  isFetching,
  isPlaceholderData,
  serverTotalRecords,
  matchesItem,
}: SearchListResolutionParams<T>): SearchListResolution<T> {
  const searchTerm = liveSearch.trim();
  const committedTerm = (committedSearch ?? "").trim();
  const hasActiveSearch = searchTerm.length > 0;
  const isDebouncePending = searchTerm !== committedTerm;
  const isQueryBusy = isLoading || isFetching || isPlaceholderData;

  if (hasActiveSearch) {
    const isSearching = isDebouncePending || isQueryBusy;

    if (isSearching) {
      const pool = mergeUniqueByKey(serverItems, cachedBaseItems, getKey);
      const filtered = pool.filter((item) => matchesItem(item, searchTerm));
      return {
        items: filtered,
        searchTerm,
        hasActiveSearch: true,
        isSearching: true,
        isInterim: true,
        resultCount: filtered.length,
      };
    }

    return {
      items: [...serverItems],
      searchTerm,
      hasActiveSearch: true,
      isSearching: false,
      isInterim: false,
      resultCount: serverTotalRecords ?? serverItems.length,
    };
  }

  if ((isDebouncePending || isPlaceholderData) && cachedBaseItems.length > 0) {
    return {
      items: [...cachedBaseItems],
      searchTerm: "",
      hasActiveSearch: false,
      isSearching: false,
      isInterim: true,
      resultCount: cachedBaseItems.length,
    };
  }

  return {
    items: [...serverItems],
    searchTerm: "",
    hasActiveSearch: false,
    isSearching: false,
    isInterim: false,
    resultCount: serverTotalRecords ?? serverItems.length,
  };
}
