import { intakeDefinitionSchema, supportTicketExample } from '@fmweb/shared';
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
