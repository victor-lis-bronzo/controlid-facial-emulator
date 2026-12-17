import { PAGE_SIZES } from '../lib/pagination.ts';

const BUTTON =
  'rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 cursor-pointer';
const SELECT =
  'rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm text-ink focus:border-focus focus:outline-none';

interface PagerProps {
  /** Zero-based current page. */
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  /** Known number of rows. When `null` (a filtered server query) only the page is shown. */
  total: number | null;
  /** Whether a next page exists; defaults to what `total` says. Server-paged tables pass it. */
  hasNext?: boolean;
  /** Disables the buttons while a page loads. */
  busy?: boolean;
}

/** The footer shared by every table: count, page, previous / next and the page-size selector. */
export function Pager({ page, pageSize, onPageChange, onPageSizeChange, total, hasNext, busy = false }: PagerProps) {
  const pageCount = total === null ? null : Math.max(1, Math.ceil(total / pageSize));
  const next = hasNext ?? (pageCount !== null && page < pageCount - 1);
  const summary =
    total === null
      ? `Resultado do filtro · página ${page + 1}`
      : `${total} registro(s) · página ${page + 1} de ${pageCount}`;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-sm text-muted">
      <span>{summary}</span>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs">
          Linhas por página
          <select
            aria-label="Linhas por página"
            className={SELECT}
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className={BUTTON} disabled={page === 0 || busy} onClick={() => onPageChange(page - 1)}>
          Anterior
        </button>
        <button type="button" className={BUTTON} disabled={!next || busy} onClick={() => onPageChange(page + 1)}>
          Próxima
        </button>
      </div>
    </div>
  );
}
