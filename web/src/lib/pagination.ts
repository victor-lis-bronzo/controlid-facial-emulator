import { useMemo, useState, useSyncExternalStore } from 'react';

/** Page sizes offered by every table of the panel. */
export const PAGE_SIZES = [10, 20, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 10;
export const PAGE_SIZE_STORAGE_KEY = 'panel.pageSize';

const isPageSize = (value: number): boolean => (PAGE_SIZES as readonly number[]).includes(value);

function readStored(): number {
  try {
    const stored = Number(window.sessionStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    return isPageSize(stored) ? stored : DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

// One value for the whole panel: a tiny module-level store shared by every table.
let current: number | null = null;
const listeners = new Set<() => void>();

function getPageSize(): number {
  if (current === null) current = readStored();
  return current;
}

function setPageSize(size: number): void {
  if (!isPageSize(size)) return;
  current = size;
  try {
    window.sessionStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(size));
  } catch {
    // Storage unavailable: the choice only lasts while the page stays loaded.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Forgets the in-memory value so the next read goes to `sessionStorage` again (used by tests). */
export function resetPageSizeCache(): void {
  current = null;
  listeners.forEach((listener) => listener());
}

/** The panel-wide page size and its setter. */
export function usePageSize(): [number, (size: number) => void] {
  const size = useSyncExternalStore(subscribe, getPageSize, () => DEFAULT_PAGE_SIZE);
  return [size, setPageSize];
}

export interface Pagination<T> {
  /** The rows of the current page. */
  visible: T[];
  total: number;
  /** Zero-based current page, always a valid one for the list. */
  page: number;
  pageCount: number;
  pageSize: number;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
}

/**
 * Pages a list kept in the browser. The page is clamped on every render, so after a delete or a
 * reload that shrinks the list the table stays on the last valid page.
 */
export function usePagination<T>(items: T[]): Pagination<T> {
  const [pageSize, changePageSize] = usePageSize();
  const [requested, setRequested] = useState(0);
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(requested, pageCount - 1);
  const visible = useMemo(() => items.slice(page * pageSize, (page + 1) * pageSize), [items, page, pageSize]);
  return {
    visible,
    total: items.length,
    page,
    pageCount,
    pageSize,
    setPage: setRequested,
    setPageSize: (size) => {
      setRequested(0);
      changePageSize(size);
    },
  };
}
