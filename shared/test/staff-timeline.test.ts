import { describe, expect, it } from 'vitest';
import {
  addDays,
  buildStaffTimeline,
  civilFromDays,
  daysFromCivil,
  eventRegistrationExample,
  INTAKE_SCHEMA_VERSION,
  intakeDefinitionSchema,
  isIsoDay,
  monthRange,
  weekRange
} from '../src/index';

describe('staff timeline configuration', () => {
  it('requires a mapped label and two distinct mapped Date fields, and drops the rule on legacy versions', () => {
    const base = eventRegistrationExample().definition;
    const withDates = {
      ...base,
      fields: [
        ...base.fields,
        { id: 'starts', fmFieldName: 'Starts', label: 'Starts', kind: 'date' as const, required: false, helpText: '', maxLength: 10 },
        { id: 'ends', fmFieldName: 'Ends', label: 'Ends', kind: 'date' as const, required: false, helpText: '', maxLength: 10 }
      ]
    };
    const parsed = intakeDefinitionSchema.parse({
      ...withDates,
      staffTimeline: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' }
    });
    expect(parsed.staffTimeline).toEqual({ labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' });
    expect(eventRegistrationExample().definition.staffTimeline).toBeUndefined();

    for (const staffTimeline of [
      { labelFieldId: 'name', startFieldId: 'name', endFieldId: 'ends' },
      { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'starts' },
      { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'missing' },
      { labelFieldId: 'missing', startFieldId: 'starts', endFieldId: 'ends' }
    ]) {
      expect(() => intakeDefinitionSchema.parse({ ...withDates, staffTimeline })).toThrow();
    }

    const saved = {
      id: 'registration',
      layoutId: '11111111-1111-4111-8111-111111111111',
      environmentId: 'development',
      title: 'Event registration',
      staffTimeline: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' },
      fields: withDates.fields
    };
    for (const version of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const opened = intakeDefinitionSchema.parse({ ...saved, schemaVersion: version });
      expect(opened.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
      expect(opened.staffTimeline).toBeUndefined();
    }
    const current = intakeDefinitionSchema.parse({ ...saved, schemaVersion: INTAKE_SCHEMA_VERSION });
    expect(current.staffTimeline).toEqual({ labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' });
  });
});

describe('calendar-day arithmetic without time zones', () => {
  it('validates real ISO calendar days including leap-year rules', () => {
    for (const good of ['2024-02-29', '2000-02-29', '2026-01-01', '2026-12-31']) expect(isIsoDay(good), good).toBe(true);
    for (const bad of ['2023-02-29', '1900-02-29', '0000-01-01', '2026-02-30', '2026-13-01', '2026-00-10', '2026-1-01', '2026/01/01', '']) {
      expect(isIsoDay(bad), bad).toBe(false);
    }
  });

  it('round-trips civil days and computes Monday-start week and calendar-month ranges', () => {
    for (const iso of ['0001-01-01', '1970-01-01', '2024-02-29', '2026-12-18', '9999-12-31']) {
      expect(civilFromDays(daysFromCivil(iso))).toBe(iso);
    }
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');

    // 2026-12-18 is a Friday: its Monday-start week is Dec 14..20.
    expect(weekRange('2026-12-18')).toEqual({ start: '2026-12-14', end: '2026-12-20', days: 7 });
    expect(monthRange('2026-02-18')).toEqual({ start: '2026-02-01', end: '2026-02-28', days: 28 });
    expect(monthRange('2024-02-18')).toEqual({ start: '2024-02-01', end: '2024-02-29', days: 29 });
    expect(monthRange('2026-12-18')).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });

    // Pre-1970 days use negative offsets from 1970-01-01: the week must still start on Monday
    // and contain the anchor day.
    expect(weekRange('1969-12-28')).toEqual({ start: '1969-12-22', end: '1969-12-28', days: 7 });
    expect(weekRange('1969-12-29')).toEqual({ start: '1969-12-29', end: '1970-01-04', days: 7 });
    expect(weekRange('1965-06-15')).toEqual({ start: '1965-06-14', end: '1965-06-20', days: 7 });
  });
});

describe('staff timeline range layout', () => {
  const query = { labelField: 'Project', startField: 'Start', endField: 'End' };
  const rows = [
    // Starts before December and ends inside it: must appear clipped at the left edge.
    { recordId: '10', values: { Project: 'Long foundation', Start: '2026-11-20', End: '2026-12-05' } },
    // One-day item on Dec 5 (adjacent to Long foundation's clipped end).
    { recordId: '2', values: { Project: 'Handover', Start: '2026-12-05', End: '2026-12-05' } },
    // Overlapping item Dec 3..10.
    { recordId: '3', values: { Project: 'Fit-out', Start: '2026-12-03', End: '2026-12-10' } },
    // Tie on start and end with recordId '3': stable recordId order puts '21' after '3'.
    { recordId: '21', values: { Project: 'Fit-out B', Start: '2026-12-03', End: '2026-12-10' } },
    // Spans past the right edge of December.
    { recordId: '4', values: { Project: 'Landscaping', Start: '2026-12-28', End: '2027-01-09' } },
    // Completely outside December.
    { recordId: '5', values: { Project: 'Next year', Start: '2027-02-01', End: '2027-02-03' } },
    // Missing, invalid and inverted ranges: skipped and counted separately.
    { recordId: '6', values: { Project: 'Missing end', Start: '2026-12-04', End: '' } },
    { recordId: '7', values: { Project: 'Not a date', Start: '2026-02-30', End: '2026-03-02' } },
    { recordId: '8', values: { Project: 'Inverted', Start: '2026-12-12', End: '2026-12-11' } }
  ];

  it('clips at both viewport edges, orders by start, end and stable recordId, and counts skipped and outside items', () => {
    const result = buildStaffTimeline(rows, query, { scale: 'month', anchorDay: '2026-12-18' });
    expect(result.range).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
    expect(result.skipped).toBe(3);
    expect(result.outsideRange).toBe(1);

    // Ordered by start, then end, then recordId: Nov 20, Dec 3 ('3' then '21'), Dec 5 ('2'), Dec 28.
    expect(result.items.map((item) => item.recordId)).toEqual(['10', '3', '21', '2', '4', '5']);
    const [longFoundation, fitOut, , handover, landscaping, nextYear] = result.items;
    expect(longFoundation).toMatchObject({
      start: '2026-11-20',
      end: '2026-12-05',
      leftPercent: 0,
      widthPercent: (5 / 31) * 100,
      clippedStart: true,
      clippedEnd: false,
      inRange: true
    });
    expect(fitOut).toMatchObject({
      leftPercent: (2 / 31) * 100,
      widthPercent: (8 / 31) * 100,
      clippedStart: false,
      clippedEnd: false
    });
    expect(handover).toMatchObject({
      leftPercent: (4 / 31) * 100,
      widthPercent: (1 / 31) * 100
    });
    expect(landscaping).toMatchObject({
      leftPercent: (27 / 31) * 100,
      widthPercent: (4 / 31) * 100,
      clippedStart: false,
      clippedEnd: true
    });
    expect(nextYear).toMatchObject({ inRange: false });
  });

  it('renders adjacent and overlapping items on the week scale and defaults to the earliest item’s month', () => {
    const week = buildStaffTimeline(rows, query, { scale: 'week', anchorDay: '2026-12-05' });
    expect(week.range).toEqual({ start: '2026-11-30', end: '2026-12-06', days: 7 });
    const inWeek = week.items.filter((item) => item.inRange);
    expect(inWeek.map((item) => item.recordId)).toEqual(['10', '3', '21', '2']);
    expect(inWeek[0]).toMatchObject({ leftPercent: 0, widthPercent: (6 / 7) * 100, clippedStart: true });
    expect(inWeek[3]).toMatchObject({ leftPercent: (5 / 7) * 100, widthPercent: (1 / 7) * 100 });

    const defaulted = buildStaffTimeline(rows, query, { scale: 'month' });
    expect(defaulted.range.start).toBe('2026-11-01');
    const empty = buildStaffTimeline([], query, { scale: 'month', anchorDay: '2026-12-18' });
    expect(empty).toMatchObject({ items: [], skipped: 0, outsideRange: 0 });
  });
});
