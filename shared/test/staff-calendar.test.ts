import { describe, expect, it } from 'vitest';
import {
  buildStaffCalendar,
  eventRegistrationExample,
  INTAKE_SCHEMA_VERSION,
  intakeDefinitionSchema,
  parseStaffCalendarMove,
  planStaffCalendarMove,
  type IntakeDefinition
} from '../src/index';

describe('staff calendar configuration', () => {
  const base = eventRegistrationExample().definition;
  const withDates = {
    ...base,
    fields: [
      ...base.fields,
      {
        id: 'starts',
        fmFieldName: 'Starts',
        label: 'Starts',
        kind: 'date' as const,
        required: false,
        helpText: '',
        maxLength: 10
      },
      {
        id: 'ends',
        fmFieldName: 'Ends',
        label: 'Ends',
        kind: 'date' as const,
        required: false,
        helpText: '',
        maxLength: 10
      }
    ]
  };

  it('requires a mapped label and a mapped Date start, allows an optional different Date end, and drops the rule on legacy versions', () => {
    const startOnly = intakeDefinitionSchema.parse({
      ...withDates,
      staffCalendar: { labelFieldId: 'name', startFieldId: 'starts' }
    });
    expect(startOnly.staffCalendar).toEqual({ labelFieldId: 'name', startFieldId: 'starts' });
    const full = intakeDefinitionSchema.parse({
      ...withDates,
      staffCalendar: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' }
    });
    expect(full.staffCalendar).toEqual({
      labelFieldId: 'name',
      startFieldId: 'starts',
      endFieldId: 'ends'
    });
    expect(eventRegistrationExample().definition.staffCalendar).toBeUndefined();

    for (const staffCalendar of [
      { labelFieldId: 'name', startFieldId: 'name' },
      { labelFieldId: 'name', startFieldId: 'missing' },
      { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'starts' },
      { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'name' },
      { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'missing' },
      { labelFieldId: 'missing', startFieldId: 'starts' }
    ]) {
      expect(
        () => intakeDefinitionSchema.parse({ ...withDates, staffCalendar }),
        JSON.stringify(staffCalendar)
      ).toThrow();
    }

    const saved = {
      id: 'registration',
      layoutId: '11111111-1111-4111-8111-111111111111',
      environmentId: 'development',
      title: 'Event registration',
      staffCalendar: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' },
      fields: withDates.fields
    };
    for (const version of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      const opened = intakeDefinitionSchema.parse({ ...saved, schemaVersion: version });
      expect(opened.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
      expect(opened.staffCalendar).toBeUndefined();
    }
    const current = intakeDefinitionSchema.parse({
      ...saved,
      schemaVersion: INTAKE_SCHEMA_VERSION
    });
    expect(current.staffCalendar).toEqual({
      labelFieldId: 'name',
      startFieldId: 'starts',
      endFieldId: 'ends'
    });
  });
});

describe('staff calendar month layout', () => {
  const query = { labelField: 'Project', startField: 'Start', endField: 'End' };
  const rows = [
    // One-day item with a blank end: occupies its start day.
    { recordId: '1', values: { Project: 'One day', Start: '2026-12-15', End: '' } },
    // Spans the end of December into January.
    { recordId: '2', values: { Project: 'Year end close', Start: '2026-12-30', End: '2027-01-02' } },
    // Begins before December and ends inside it.
    { recordId: '3', values: { Project: 'November carry-over', Start: '2026-11-28', End: '2026-12-02' } },
    // Completely outside December and January.
    { recordId: '4', values: { Project: 'February', Start: '2027-02-01', End: '2027-02-01' } },
    // Invalid, inverted and missing dates are excluded and counted.
    { recordId: '5', values: { Project: 'Bad start', Start: '2026-02-30', End: '2026-03-02' } },
    { recordId: '6', values: { Project: 'Bad end', Start: '2026-12-05', End: '2026-12-32' } },
    { recordId: '7', values: { Project: 'Inverted', Start: '2026-12-12', End: '2026-12-11' } },
    { recordId: '8', values: { Project: 'Missing start', Start: '', End: '2026-12-01' } }
  ];

  it('shows overlapping events with clipping and counts, and agrees across the December/January boundary', () => {
    const december = buildStaffCalendar(rows, query, { monthAnchor: '2026-12-18' });
    expect(december.month).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
    expect(december.skipped).toBe(4);
    expect(december.outsideRange).toBe(1);
    expect(december.events.map((event) => event.recordId)).toEqual(['3', '1', '2']);
    expect(december.events[0]).toMatchObject({
      label: 'November carry-over',
      start: '2026-11-28',
      end: '2026-12-02',
      clippedStart: true,
      clippedEnd: false
    });
    expect(december.events[1]).toMatchObject({
      label: 'One day',
      start: '2026-12-15',
      end: '2026-12-15',
      clippedStart: false,
      clippedEnd: false
    });
    expect(december.events[2]).toMatchObject({
      label: 'Year end close',
      start: '2026-12-30',
      end: '2027-01-02',
      clippedStart: false,
      clippedEnd: true
    });

    const january = buildStaffCalendar(rows, query, { monthAnchor: '2027-01-10' });
    expect(january.month).toEqual({ start: '2027-01-01', end: '2027-01-31', days: 31 });
    expect(january.skipped).toBe(4);
    expect(january.outsideRange).toBe(3);
    expect(january.events).toHaveLength(1);
    expect(january.events[0]).toMatchObject({
      recordId: '2',
      label: 'Year end close',
      start: '2026-12-30',
      end: '2027-01-02',
      clippedStart: true,
      clippedEnd: false
    });
  });

  it('treats events as their start day when no end field is configured and shows the month of today without an anchor', () => {
    const startOnly = buildStaffCalendar(
      [
        { recordId: 'a', values: { Project: 'Single', Start: '2026-12-31' } },
        { recordId: 'b', values: { Project: 'Next', Start: '2027-01-01' } }
      ],
      { labelField: 'Project', startField: 'Start' },
      { today: '2026-12-15' }
    );
    expect(startOnly.month).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
    expect(startOnly.events).toEqual([
      {
        recordId: 'a',
        label: 'Single',
        start: '2026-12-31',
        end: '2026-12-31',
        clippedStart: false,
        clippedEnd: false
      }
    ]);
    expect(startOnly.outsideRange).toBe(1);
  });

});

describe('staff calendar time-zone independence', () => {
  it('computes civil days without constructing or reading a Date', () => {
    const rows = [
      { recordId: '1', values: { Project: 'One day', Start: '2026-12-15', End: '' } },
      { recordId: '2', values: { Project: 'Year end', Start: '2026-12-30', End: '2027-01-02' } }
    ];
    const original = globalThis.Date;
    const fail = () => { throw new Error('Date must not be used for calendar arithmetic'); };
    const GuardedDate = new Proxy(original, {
      construct: fail,
      apply: fail,
      get(target, property, receiver) {
        if (property === 'now' || property === 'UTC' || property === 'parse') fail();
        return Reflect.get(target, property, receiver);
      }
    });
    globalThis.Date = GuardedDate as unknown as DateConstructor;
    try {
      const result = buildStaffCalendar(
        rows,
        { labelField: 'Project', startField: 'Start', endField: 'End' },
        { monthAnchor: '2026-12-31' }
      );
      expect(result.events.map((event) => [event.recordId, event.start, event.end])).toEqual([
        ['1', '2026-12-15', '2026-12-15'],
        ['2', '2026-12-30', '2027-01-02']
      ]);
      expect(result.month).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
    } finally {
      globalThis.Date = original;
    }
  });
});

describe('staff calendar days, zones and sizes', () => {
  const query = { labelField: 'Project', startField: 'Start', endField: 'End' };

  it('keeps an event on the same civil day in every time zone, including the days the clocks change', () => {
    // The days the clocks change: the United States moves on 8 March 2026, the European Union on
    // 25 October 2026 and on 1 November 2026. An all-day event must not move on any of them.
    const rows = [
      { recordId: '1', values: { Project: 'Spring forward', Start: '2026-03-08', End: '2026-03-08' } },
      { recordId: '2', values: { Project: 'Autumn change', Start: '2026-10-25', End: '2026-10-25' } },
      { recordId: '3', values: { Project: 'Last clock change', Start: '2026-11-01', End: '2026-11-01' } }
    ];
    const zones = ['UTC', 'America/New_York', 'Europe/Berlin', 'Australia/Sydney', 'Pacific/Auckland'];
    // This package carries no Node types of its own, so the environment is reached through a
    // cast: the time zone still changes, and the code still type-checks.
    const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
    const withZone = <T>(zone: string, run: () => T): T => {
      const previous = env.TZ;
      env.TZ = zone;
      try {
        return run();
      } finally {
        if (previous === undefined) delete env.TZ;
        else env.TZ = previous;
      }
    };
    // The zones are really different: a run that ignored them would prove nothing.
    const offsets = zones.map((zone) => withZone(zone, () => new Date('2026-06-15T12:00:00Z').getTimezoneOffset()));
    expect(new Set(offsets).size).toBeGreaterThan(1);
    const results = zones.map((zone) => withZone(zone, () => buildStaffCalendar(rows, query, { monthAnchor: '2026-03-08' })));
    for (const result of results) {
      expect(result.month).toEqual({ start: '2026-03-01', end: '2026-03-31', days: 31 });
      expect(result.events.map((event) => [event.recordId, event.start, event.end])).toEqual([
        ['1', '2026-03-08', '2026-03-08']
      ]);
      expect(result.skipped).toBe(0);
      expect(result.outsideRange).toBe(2);
    }
    // The same three events, read in their own months, keep their days as well.
    const october = withZone('Pacific/Auckland', () => buildStaffCalendar(rows, query, { monthAnchor: '2026-10-15' }));
    expect(october.events.map((event) => [event.recordId, event.start, event.end])).toEqual([
      ['2', '2026-10-25', '2026-10-25']
    ]);
    const november = withZone('Pacific/Auckland', () => buildStaffCalendar(rows, query, { monthAnchor: '2026-11-15' }));
    expect(november.events.map((event) => [event.recordId, event.start, event.end])).toEqual([
      ['3', '2026-11-01', '2026-11-01']
    ]);
  });

  it('spans an event over several days and past midnight, and keeps its first and last day', () => {
    const nightShift = [{ recordId: '1', values: { Project: 'Night shift', Start: '2026-10-30', End: '2026-11-02' } }];
    const result = buildStaffCalendar(nightShift, query, { monthAnchor: '2026-10-15' });
    expect(result.month).toEqual({ start: '2026-10-01', end: '2026-10-31', days: 31 });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      start: '2026-10-30',
      end: '2026-11-02',
      clippedStart: false,
      clippedEnd: true
    });
    // The event runs four days: the thirtieth of October and the first of November are both
    // part of it, and the last day it names is the one after the month ends.
    const november = buildStaffCalendar(nightShift, query, { monthAnchor: '2026-11-15' });
    expect(november.events[0]).toMatchObject({
      start: '2026-10-30',
      end: '2026-11-02',
      clippedStart: true,
      clippedEnd: false
    });
  });

  it('returns an empty month with no events and no counts when nothing is dated', () => {
    const empty = buildStaffCalendar([], query, { monthAnchor: '2026-10-15' });
    expect(empty.month).toEqual({ start: '2026-10-01', end: '2026-10-31', days: 31 });
    expect(empty.events).toEqual([]);
    expect(empty.skipped).toBe(0);
    expect(empty.outsideRange).toBe(0);
    // A record without a date is counted, not drawn.
    const undated = buildStaffCalendar(
      [{ recordId: '1', values: { Project: 'No date', Start: '', End: '' } }],
      query,
      { monthAnchor: '2026-10-15' }
    );
    expect(undated.events).toEqual([]);
    expect(undated.skipped).toBe(1);
  });

  it('opens a calendar that has no dated record on the current month, not on January 1970', () => {
    const undated = buildStaffCalendar([], query, { today: '2026-03-15' });
    expect(undated.month).toEqual({ start: '2026-03-01', end: '2026-03-31', days: 31 });
    expect(undated.events).toEqual([]);

    // Without a day of its own the calendar opens on the month it is read in.
    const before = new Date().toISOString().slice(0, 7);
    const current = buildStaffCalendar([], query);
    const after = new Date().toISOString().slice(0, 7);
    expect([before, after]).toContain(current.month.start.slice(0, 7));
    expect(current.month.start).not.toBe('1970-01-01');
  });

  it('keeps every event of a busy month, in order, and counts what it left out', () => {
    const many = Array.from({ length: 1200 }, (_, index) => {
      const day = String((index % 31) + 1).padStart(2, '0');
      return {
        recordId: String(index + 1),
        values: { Project: 'Event ' + index, Start: '2026-10-' + day, End: '2026-10-' + day }
      };
    });
    const busy = buildStaffCalendar(many, query, { monthAnchor: '2026-10-15' });
    expect(busy.events).toHaveLength(1200);
    expect(busy.skipped).toBe(0);
    expect(busy.outsideRange).toBe(0);
    // Ordered by first day, then last day, then the numeric record id.
    const starts = busy.events.map((event) => event.start);
    expect([...starts].sort()).toEqual(starts);
    const firstDay = busy.events.filter((event) => event.start === '2026-10-01').map((event) => Number(event.recordId));
    expect(firstDay).toEqual([...firstDay].sort((left, right) => left - right));
    // A record outside the month is counted, not drawn.
    const withStranger = buildStaffCalendar(
      [...many, { recordId: '2000', values: { Project: 'Next year', Start: '2027-01-05', End: '2027-01-05' } }],
      query,
      { monthAnchor: '2026-10-15' }
    );
    expect(withStranger.events).toHaveLength(1200);
    expect(withStranger.outsideRange).toBe(1);
  });
});

describe('moving one calendar event', () => {
  const base = eventRegistrationExample().definition;
  const date = (id: string, fmFieldName: string, more: object = {}) => ({
    id, fmFieldName, label: fmFieldName, kind: 'date' as const, required: false, helpText: '', maxLength: 10, ...more
  });
  const form = (start: object = {}, end: object = {}): IntakeDefinition =>
    intakeDefinitionSchema.parse({
      ...base,
      fields: [...base.fields, date('starts', 'Starts', start), date('ends', 'Ends', end)],
      staffCalendar: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' }
    });
  const stored = { ' Full Name ': 'Year end', Notes: 'n'.repeat(12000), Starts: '2026-12-30', Ends: '2027-01-02' };
  const shown = { start: '2026-12-30', end: '2027-01-02' };

  it('writes the two dates and no other field, keeping the length of the event', () => {
    expect(planStaffCalendarMove(form(), stored, { ...shown, days: 1 })).toEqual({
      status: 'ok',
      fieldData: { Starts: '2026-12-31', Ends: '2027-01-03' }
    });
    expect(planStaffCalendarMove(form(), { ...stored, Ends: '' }, { start: '2026-12-30', end: '2026-12-30', days: -1 }))
      .toEqual({ status: 'ok', fieldData: { Starts: '2026-12-29' } });
  });

  it('reports a conflict when the record no longer has the dates the calendar showed', () => {
    for (const changed of [{ Starts: '2027-01-01' }, { Ends: '2027-01-05' }, { Starts: '' }, { Ends: '' }]) {
      expect(planStaffCalendarMove(form(), { ...stored, ...changed }, { ...shown, days: 1 })).toEqual({ status: 'conflict' });
    }
  });

  it('refuses a read-only date, a form without a calendar, and a day past the last year', () => {
    expect(planStaffCalendarMove(form({ readOnly: 'always' }), stored, { ...shown, days: 1 }))
      .toMatchObject({ status: 'invalid', errors: [{ fieldId: 'starts' }] });
    expect(planStaffCalendarMove({ ...form(), staffCalendar: undefined }, stored, { ...shown, days: 1 }).status).toBe('invalid');
    expect(planStaffCalendarMove(form(), { ...stored, Starts: '9999-12-31', Ends: '' }, { start: '9999-12-31', end: '9999-12-31', days: 1 }).status)
      .toBe('invalid');
  });

  it('moves an event in the past even when the public form asks for a future date', () => {
    expect(planStaffCalendarMove(form({ validation: 'today-or-later' }), { ...stored, Starts: '2020-01-02', Ends: '' },
      { start: '2020-01-02', end: '2020-01-02', days: 1 })).toEqual({ status: 'ok', fieldData: { Starts: '2020-01-03' } });
  });

  it('reads only a complete one-day move out of a request', () => {
    expect(parseStaffCalendarMove({ ...shown, days: 1, other: true })).toEqual({ ...shown, days: 1 });
    for (const bad of [{ ...shown, days: 2 }, { ...shown, days: '1' }, { start: '2026-02-30', end: '2026-03-01', days: 1 }, { start: '2026-12-30', days: 1 }]) {
      expect(parseStaffCalendarMove(bad)).toBeUndefined();
    }
  });
});
