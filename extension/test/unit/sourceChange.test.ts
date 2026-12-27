import {
  intakeDefinitionSchema,
  intakeStarters,
  type IntakeDefinition,
  type IntakeField
} from '@fmweb/shared';
import { describe, expect, it } from 'vitest';

import { dropLostReferences, fieldsForSavedForm } from '../../src/services/sourceChange';

const example = (id: string) =>
  intakeStarters.find((starter) => starter.id === id)!.example().definition;
const without = (definition: IntakeDefinition, ...ids: string[]) =>
  dropLostReferences({
    ...definition,
    fields: definition.fields.filter((field) => !ids.includes(field.id))
  });

describe('changing the fields of a saved form', () => {
  it.each(intakeStarters)('leaves $id as it is while every field stays', (starter) => {
    const { definition } = starter.example();
    const { definition: settled, lost } = dropLostReferences(definition);
    expect(lost).toEqual([]);
    expect(settled).toEqual(definition);
  });

  it.each(intakeStarters)('leaves $id valid whichever field goes', (starter) => {
    const { definition } = starter.example();
    for (const { id, pageId } of definition.fields) {
      // An empty step is removed before this runs.
      if (definition.fields.filter((field) => field.pageId === pageId).length < 2) continue;
      expect(intakeDefinitionSchema.safeParse(without(definition, id).definition).error).toBe(
        undefined
      );
    }
  });

  it('never gives a new field the identifier of another', () => {
    const field = (id: string, fmFieldName: string) =>
      ({ ...example('contact-form').fields[0]!, id, fmFieldName }) as IntakeField;
    const previous = {
      ...example('contact-form'),
      fields: [field('field-1', 'Email'), field('field-2', 'Subject')]
    };
    const picked = [field('field-1', 'Staff Email'), field('field-2', 'Email')];
    const same = fieldsForSavedForm(previous, picked, true);
    expect(same.map(({ id, fmFieldName }) => [id, fmFieldName])).toEqual([
      ['field-3', 'Staff Email'],
      ['field-1', 'Email']
    ]);
    // On another layout the same name is another field.
    const other = fieldsForSavedForm(previous, picked, false).map(({ id }) => id);
    expect(other).toEqual(['field-3', 'field-4']);
  });

  it('turns a page off when the rule that limits its records is gone', () => {
    const portal = example('suggestion-box');
    const [first, second] = portal.views!.list!.fields;
    const limited = intakeDefinitionSchema.parse({
      ...portal,
      views: {
        list: { ...portal.views!.list, fields: [first], filter: [{ fieldId: second, equals: 'x' }] }
      }
    });
    const { definition, lost } = without(limited, second!);
    expect(definition.views).toBeUndefined();
    expect(lost).toContain('The record list is turned off.');
  });

  it('does not reuse the identifier of a related group', () => {
    const form = example('contact-form');
    const group = { id: 'field-1', portal: 'P', label: 'P', fields: [] } as never;
    const picked = [{ ...form.fields[0]!, id: 'field-1', fmFieldName: 'New' }];
    const [field] = fieldsForSavedForm({ ...form, related: [group] }, picked, true);
    expect(field!.id).toBe('field-2');
  });

  it('turns off a jump, a calendar and a confirmation that lost their field', () => {
    const base = example('contact-form').fields[0]!;
    const form = intakeDefinitionSchema.parse({
      ...example('contact-form'),
      pages: [
        { id: 'one', branch: { fieldId: 'pick', equals: 'A', targetPageId: 'three' } },
        { id: 'two' },
        { id: 'three' }
      ],
      fields: [
        { ...base, id: 'title', fmFieldName: 'Title', pageId: 'one' },
        { ...base, id: 'pick', fmFieldName: 'Pick', kind: 'select', options: ['A'], pageId: 'one' },
        { ...base, id: 'day', fmFieldName: 'Day', kind: 'date', maxLength: 10, pageId: 'two' },
        { ...base, id: 'email', fmFieldName: 'Email', kind: 'email', pageId: 'three' },
        { ...base, id: 'note', fmFieldName: 'Note', pageId: 'three' }
      ],
      staffCalendar: { labelFieldId: 'title', startFieldId: 'day' },
      confirmation: { addressFieldId: 'email', subject: '{title}', body: 'Hi {title}: {note}' }
    });
    const jump = without(form, 'pick');
    expect(jump.definition.pages![0]!.branch).toBeUndefined();
    expect(jump.lost).toEqual(['The jump on step 1 is turned off.']);
    const mail = without(form, 'email');
    expect(mail.definition.confirmation).toBeUndefined();
    expect(mail.lost).toEqual(['The confirmation email is turned off.']);
    const title = dropLostReferences(
      { ...form, fields: form.fields.filter(({ id }) => id !== 'title') },
      form.fields
    );
    expect(title.definition.staffCalendar).toBeUndefined();
    expect(title.definition.confirmation).toMatchObject({
      subject: form.title,
      body: 'Hi : {note}'
    });
    expect(title.lost).toHaveLength(2);
  });

  it('turns sign-in off with the list that customers reach it from', () => {
    const portal = example('customer-portal');
    const [only, ...rest] = portal.views!.list!.fields;
    const form = intakeDefinitionSchema.parse({
      ...portal,
      description: 'Send a request, or sign in to see the ones you sent.',
      views: {
        ...portal.views,
        list: { ...portal.views!.list, fields: [only] },
        detail: { ...portal.views!.detail, fields: [only, ...rest] }
      }
    });
    const { definition, lost } = without(form, only!);
    expect(definition.views).toBeUndefined();
    expect(definition.description).toBe('Send a request.');
    expect(lost).toContain('Customer sign-in is turned off.');
  });

  it('keeps a field locked when the rule that could unlock it is gone', () => {
    const form = example('contact-form');
    const [first, second] = form.fields;
    const locked = {
      ...form,
      fields: [first!, { ...second!, readOnly: { fieldId: first!.id, equals: 'x' } }]
    };
    const { definition, lost } = without(locked, first!.id);
    expect(definition.fields[0]!.readOnly).toBe('always');
    expect(lost).toHaveLength(1);
  });
});
