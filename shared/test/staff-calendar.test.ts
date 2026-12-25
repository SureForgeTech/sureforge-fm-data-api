import { describe, expect, it } from 'vitest';
import {
  buildStaffCalendar,
  eventRegistrationExample,
  INTAKE_SCHEMA_VERSION,
  intakeDefinitionSchema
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
    for (const version of [1, 2, 3, 4, 5, 6, 7, 8]) {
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

  it('treats events as their start day when no end field is configured and defaults the month to the earliest event', () => {
    const startOnly = buildStaffCalendar(
      [
        { recordId: 'a', values: { Project: 'Single', Start: '2026-12-31' } },
        { recordId: 'b', values: { Project: 'Next', Start: '2027-01-01' } }
      ],
      { labelField: 'Project', startField: 'Start' }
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
