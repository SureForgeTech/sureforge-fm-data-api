import { describe, expect, it } from 'vitest';
import { staffGridIncomplete, staffGridPage, STAFF_GRID_PAGE_SIZE, type StaffGridRow } from './staff-grid';

// A synthetic read of thirty rows: three pages of ten, scores that tie (so the order of equal
// cells is visible), and one name that only exists on the last page of the unfiltered read.
const rows: StaffGridRow[] = Array.from({ length: 30 }, (_, index) => ({
  recordId: String(index + 1),
  values: {
    Name: index === 27 ? 'Zoe Faro' : `Contact ${String(index + 1).padStart(2, '0')}`,
    Score: String((index * 7) % 11)
  }
}));
const columns = ['Name', 'Score'];

describe('the grid arithmetic over an authorized read', () => {
  it('sorts and filters the whole read before it slices a page', () => {
    // Unfiltered, Zoe is on page 3 of a ten-row page: nothing on page 1 has her.
    const first = staffGridPage(rows, { columns, page: 1, pageSize: 10 });
    expect(first.rows).toHaveLength(10);
    expect(first.total).toBe(30);
    expect(first.rows.some((row) => row.values.Name === 'Zoe Faro')).toBe(false);

    // The filter runs before the page is cut, so she comes back on page 1 of one.
    const filtered = staffGridPage(rows, { columns, filter: 'zoe', page: 1, pageSize: 10 });
    expect(filtered.total).toBe(1);
    expect(filtered.pageCount).toBe(1);
    expect(filtered.rows.map((row) => row.recordId)).toEqual(['28']);
  });

  it('orders a number column by value and keeps equal cells in the read order', () => {
    const numeric = { columns, numericColumns: ['Score'], pageSize: 10 };
    const desc = staffGridPage(rows, { ...numeric, sort: { column: 'Score', direction: 'desc' }, page: 1 });
    // 10, not 9: the column is a number, not a text of digits.
    expect(desc.rows[0]?.values.Score).toBe('10');

    // Every row in one page, so the ties are visible in both directions: equal scores keep the
    // read's own order whichever way the column is sorted.
    const all = { columns, numericColumns: ['Score'], pageSize: 30 };
    const descTies = staffGridPage(rows, { ...all, sort: { column: 'Score', direction: 'desc' }, page: 1 })
      .rows.filter((row) => row.values.Score === '10').map((row) => row.recordId);
    const ascTies = staffGridPage(rows, { ...all, sort: { column: 'Score', direction: 'asc' }, page: 1 })
      .rows.filter((row) => row.values.Score === '10').map((row) => row.recordId);
    expect(descTies.length).toBeGreaterThan(1);
    expect(descTies).toEqual([...descTies].sort((a, b) => Number(a) - Number(b)));
    expect(ascTies).toEqual(descTies);
  });

  it('clamps the page into the pages the filtered rows make', () => {
    const clamped = staffGridPage(rows, { columns, page: 99, pageSize: 12 });
    expect(clamped.pageCount).toBe(3);
    expect(clamped.page).toBe(3);
    expect(clamped.rows).toHaveLength(6);

    expect(staffGridPage(rows, { columns, page: 0, pageSize: 12 }).page).toBe(1);
    // A page size that is not a size falls back to the grid's own default.
    expect(staffGridPage(rows, { columns, page: 1, pageSize: 0 }).rows).toHaveLength(STAFF_GRID_PAGE_SIZE);
    // A filter that keeps nothing still has one honest page to show.
    const none = staffGridPage(rows, { columns, filter: 'nobody-here', page: 4, pageSize: 10 });
    expect(none).toMatchObject({ rows: [], page: 1, pageCount: 1, total: 0 });
  });

  it('flags a read that stopped short before the screen claims every record', () => {
    expect(staffGridIncomplete(30, 120, undefined)).toBe(true);
    expect(staffGridIncomplete(30, undefined, true)).toBe(true);
    expect(staffGridIncomplete(30, 30, false)).toBe(false);
    expect(staffGridIncomplete(30, 30, undefined)).toBe(false);
  });
});
