/**
 * Server-side aggregation for an opt-in staff dashboard. The caller hands over the complete
 * authorized read (never the browser) and receives only counts, sums and group totals.
 */

export interface StaffDashboardRow {
  recordId: string;
  values: Record<string, string>;
}

export interface StaffDashboardQuery {
  /** Exact FileMaker field name of a mapped Number field. */
  sumField: string;
  /** Exact FileMaker field name of a mapped non-file field. */
  groupField: string;
  /** Optional exact-match filter on a mapped non-file field, applied before aggregation. */
  filter?: { field: string; equals: string };
}

export interface StaffDashboardGroup {
  /** null is the blank bucket; a literal "Unspecified" label stays its own group. */
  key: string | null;
  label: string;
  count: number;
  /** null when the group's sum is too large to be a number: the figure is unavailable. */
  total: number | null;
}

export interface StaffDashboardSummary {
  /** Records kept by the exact-match filter. */
  matched: number;
  /** Sum of the finite numeric amounts among the matched records; null when the sum is too large. */
  total: number | null;
  /** Matched records whose amount is blank: missing, never coerced to zero silently. */
  missingAmounts: number;
  /** Matched records whose amount is non-blank but not a finite decimal: surfaced, never coerced. */
  invalidAmounts: number;
  groups: StaffDashboardGroup[];
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

/**
 * Validate the optional exact-match filter before any record is read. Without a configured
 * filter field, only an absent or empty filter is accepted.
 */
export function parseStaffDashboardFilter(
  input: unknown,
  maxLength: number | undefined
): { ok: true; equals?: string } | { ok: false; message: string } {
  if (input === undefined || input === '') {
    return maxLength === undefined ? { ok: true } : { ok: true, equals: undefined };
  }
  if (maxLength === undefined) {
    return { ok: false, message: 'This dashboard does not have a filter field.' };
  }
  if (typeof input !== 'string' || input.length > maxLength || input.includes('\0')) {
    return { ok: false, message: `Use a filter of at most ${maxLength} characters without NUL bytes.` };
  }
  return { ok: true, equals: input };
}

/**
 * Filter, then aggregate the complete authorized rows. Blank group labels share one distinct
 * bucket (key null, labelled "Unspecified (blank)") that never merges with a literal label.
 */
export function summarizeStaffDashboard(
  rows: readonly StaffDashboardRow[],
  query: StaffDashboardQuery
): StaffDashboardSummary {
  const kept = query.filter
    ? rows.filter((row) => (row.values[query.filter!.field] ?? '') === query.filter!.equals)
    : rows;
  const buckets = new Map<string | null, { label: string; count: number; total: number | null }>();
  let total: number | null = 0;
  let missingAmounts = 0;
  let invalidAmounts = 0;
  // A sum that grows past the largest number is not a figure: it stays unavailable rather than
  // becoming a number that turns into null on the way out.
  const add = (current: number | null, amount: number): number | null => {
    if (current === null) return null;
    const next = current + amount;
    return Number.isFinite(next) ? next : null;
  };

  for (const row of kept) {
    const rawAmount = row.values[query.sumField] ?? '';
    const amountText = rawAmount.trim();
    let amount: number | undefined;
    if (amountText === '') {
      missingAmounts += 1;
    } else if (DECIMAL.test(amountText) && Number.isFinite(Number(amountText))) {
      amount = Number(amountText);
      total = add(total, amount);
    } else {
      invalidAmounts += 1;
    }

    const rawGroup = row.values[query.groupField] ?? '';
    const key = rawGroup.trim() === '' ? null : rawGroup;
    const bucket = buckets.get(key) ?? {
      label: key === null ? 'Unspecified (blank)' : key,
      count: 0,
      total: 0
    };
    bucket.count += 1;
    if (amount !== undefined) bucket.total = add(bucket.total, amount);
    buckets.set(key, bucket);
  }

  const groups = [...buckets.entries()]
    .map(([key, bucket]) => ({ key, ...bucket }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));

  return { matched: kept.length, total, missingAmounts, invalidAmounts, groups };
}
