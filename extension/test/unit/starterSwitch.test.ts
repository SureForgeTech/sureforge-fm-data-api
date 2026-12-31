import {
  starterById,
  intakeDefinitionSchema,
  projectTrackerExample,
  supportTicketExample
} from '@fmweb/shared';
import { expect, it } from 'vitest';
import { prepareStarterSwitch } from '../../src/services/starterSwitch';

it.each([true, false])(
  'rebuilds conditional references with the controller present = %s',
  (include) => {
    const { definition } = supportTicketExample();
    definition.confirmation = { addressFieldId: 'email', subject: 'Test', body: 'Test' };
    definition.postSubmitScript = { name: ' Test ' };
    const fields = definition.fields
      .filter((field) => include || field.id !== 'category')
      .reverse()
      .map((field, index) => ({ ...field, id: 'field-' + index }));
    const review = prepareStarterSwitch(definition, { ...definition, fields }, true);
    const draft = intakeDefinitionSchema.parse(review.definition);
    const order = draft.fields.find((field) => field.fmFieldName === 'Order Number')!;
    if (include) {
      expect(order.showWhen).toEqual({
        fieldId: fields.find((field) => field.fmFieldName === 'Category')!.id,
        equals: 'An order'
      });
    } else {
      expect(order.showWhen).toBeUndefined();
      expect(review.detail).toContain('Removed conditions — "Order Number"');
    }
    expect(review.detail).toContain('Confirmation email turned off');
    expect(review.detail).toContain('After-submit script turned off');
    expect(draft.confirmation).toBeUndefined();
    expect(draft.postSubmitScript).toBeUndefined();
  }
);

it('retains a condition whose controller already uses its proposed ID', () => {
  const { definition } = supportTicketExample();
  const fields = definition.fields.map((field, index) => ({
    ...field,
    id: `field-${index}`,
    showWhen: field.showWhen ? { ...field.showWhen, fieldId: 'field-2' } : undefined
  }));
  const proposed = intakeDefinitionSchema.parse({ ...definition, fields });
  const review = prepareStarterSwitch(definition, proposed, true);

  expect(intakeDefinitionSchema.parse(review.definition).fields[3]?.showWhen).toEqual({
    fieldId: 'field-2',
    equals: 'An order'
  });
  expect(review.detail).not.toContain('Removed conditions');
});

it('identifies removed untitled steps by their original position', () => {
  const { definition } = supportTicketExample();
  const previous = {
    ...definition,
    pages: [
      { id: 'first', title: '', description: '' },
      { id: 'last', title: '', description: '' }
    ],
    fields: definition.fields.map((field, index) => ({
      ...field,
      pageId: index ? 'first' : 'last'
    }))
  };
  const proposed = { ...previous, fields: previous.fields.slice(1) };
  expect(prepareStarterSwitch(previous, proposed, true).detail).toContain(
    'Removed steps — "Step 2"'
  );
});

it('names customer sign-in and keeps the sample text the published page replaces', () => {
  const { definition } = starterById('customer-portal')!.example();
  const review = prepareStarterSwitch(definition, definition, true);
  expect(review.detail).toContain('Customer sign-in turned off.');
  // The page shows its real wording only in place of the exact sample text.
  expect(review.definition.description).toBe(definition.description);
  expect(JSON.stringify(review.definition.fields)).not.toContain('You sign in with');
});

it('names the staff views that are turned off', () => {
  const { definition } = projectTrackerExample();
  const proposed = { ...definition, staffDashboard: undefined, staffTimeline: undefined };
  const { staffTimeline } = definition;
  const previous = {
    ...definition,
    staffCalendar: {
      labelFieldId: staffTimeline!.labelFieldId,
      startFieldId: staffTimeline!.startFieldId
    }
  };
  const { detail } = prepareStarterSwitch(previous, proposed, true);
  expect(detail).toContain('Staff calendar turned off.');
  expect(detail).toContain('Staff dashboard turned off.');
  expect(detail).toContain('Staff timeline turned off.');
  expect(prepareStarterSwitch(definition, definition, true).detail).not.toContain('Staff');
});

it('keeps a page that shows records only from accepting new ones', () => {
  const { definition } = supportTicketExample();
  const { definition: draft } = prepareStarterSwitch(
    { ...definition, recordUse: 'read-only' },
    definition,
    true
  );
  expect(draft.recordUse).toBe('read-only');
});
