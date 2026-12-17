// fmweb-managed: runtime template v27. Staff grid paging; keep this file identical to the shipped template.
/**
 * The grid's own arithmetic over records the staff read already handed over: filter, then sort,
 * then one page. Nothing here fetches or widens the set - a bounded read stays bounded, and the
 * caller is told when it stopped early so no screen can claim to hold every record.
 */

/** One row of the grid: the id every write travels with, and the values the read authorized. */
export interface StaffGridRow {
  recordId: string;
  values: Record<string, string>;
}

export interface StaffGridSort {
  column: string;
  direction: 'asc' | 'desc';
}

export interface StaffGridPageOptions {
  /** The author's columns, in order. The filter looks at these and nothing else. */
  columns: readonly string[];
  /** Columns the form maps as numbers: they order by value, so 9 sorts after 10, not before. */
  numericColumns?: readonly string[];
  sort?: StaffGridSort | null;
  /** A phrase matched case-insensitively against the visible columns of every row. */
  filter?: string;
  /** 1-based. Clamped to the pages the filtered rows actually make. */
  page: number;
  /** Rows per page. Clamped to 1..100, the same bound a record view uses. */
  pageSize: number;
}

export interface StaffGridPage {
  /** The page's rows, in sorted order. */
  rows: StaffGridRow[];
  /** The page actually shown, clamped into range. */
  page: number;
  pageCount: number;
  /** Rows the filter kept, counted before the page slice: sort and filter ran on all of them. */
  total: number;
}

/** The page size a grid asks for when the author names none. */
export const STAFF_GRID_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

const text = (value: string | undefined): string => value ?? '';

/** An empty cell is last in both directions: a blank never leads a column. */
function compareValues(left: string, right: string, numeric: boolean): number {
  const l = text(left);
  const r = text(right);
  if (numeric) {
    const ln = Number(l);
    const rn = Number(r);
    if (Number.isFinite(ln) && Number.isFinite(rn)) return ln === rn ? 0 : ln < rn ? -1 : 1;
  }
  return l.localeCompare(r);
}

/**
 * Filter, sort and page the rows the staff read returned. The sort is stable for equal values -
 * equal cells keep the order the read handed over, in both directions - so a screen that
 * re-sorts does not shuffle rows the user was reading.
 */
export function staffGridPage(rows: readonly StaffGridRow[], options: StaffGridPageOptions): StaffGridPage {
  const needle = (options.filter ?? '').trim().toLowerCase();
  const kept = needle
    ? rows.filter((row) => options.columns.some((column) => text(row.values[column]).toLowerCase().includes(needle)))
    : [...rows];

  const sort = options.sort;
  const numeric = new Set(options.numericColumns ?? []);
  const ordered = kept
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      if (!sort) return left.index - right.index;
      const leftValue = text(left.row.values[sort.column]);
      const rightValue = text(right.row.values[sort.column]);
      const leftBlank = leftValue.trim() === '';
      const rightBlank = rightValue.trim() === '';
      if (leftBlank !== rightBlank) return leftBlank ? 1 : -1;
      const compared = compareValues(leftValue, rightValue, numeric.has(sort.column));
      if (compared !== 0) return sort.direction === 'desc' ? -compared : compared;
      // Ties keep the read's own order, whichever way the column was sorted.
      return left.index - right.index;
    })
    .map((entry) => entry.row);

  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(options.pageSize) || STAFF_GRID_PAGE_SIZE));
  const pageCount = Math.max(1, Math.ceil(ordered.length / pageSize));
  const page = Math.min(pageCount, Math.max(1, Math.trunc(options.page) || 1));
  const start = (page - 1) * pageSize;
  return { rows: ordered.slice(start, start + pageSize), page, pageCount, total: ordered.length };
}

/**
 * Whether the rows in hand are less than the records that exist. A capped read says `truncated`
 * and reports `foundCount`; either one means the grid must flag the gap before any sentence
 * about "every record" - the filter and the sort cover what was read, not what was not.
 */
export function staffGridIncomplete(loaded: number, foundCount: number | undefined, truncated: boolean | undefined): boolean {
  return truncated === true || (foundCount !== undefined && foundCount > loaded);
}
