import {
  starterById,
  intakeDefinitionSchema,
  projectTrackerExample,
  supportTicketExample,
  validateIntakeSubmission,
  type IntakeField
} from '@fmweb/shared';
import { expect, it } from 'vitest';
import {
  prepareStarterSwitch,
  suggestStarterPairs,
  targetFits,
  type StarterPair
} from '../../src/services/starterSwitch';

/** The FileMaker fields of a second layout: the same names, other identifiers. */
function targetsFor(definition: {
  fields: { fmFieldName: string; kind: IntakeField['kind']; options?: string[] }[];
}) {
  return definition.fields.map((field, index) => ({
    id: `field-${index + 1}`,
    fmFieldName: field.fmFieldName,
    kind: field.kind,
    ...(field.options ? { options: field.options } : {})
  }));
}

it('rebuilds conditional references with the controller present', () => {
  const { definition } = supportTicketExample();
  definition.confirmation = { addressFieldId: 'email', subject: 'Test', body: 'Test' };
  definition.postSubmitScript = { name: ' Test ' };
  const fields = definition.fields
    .filter((field) => field.id !== 'category')
    .reverse()
    .map((field, index) => ({ ...field, id: 'field-' + index }));
  const review = prepareStarterSwitch(definition, { ...definition, fields }, true);
  const draft = intakeDefinitionSchema.parse(review.definition);
  const order = draft.fields.find((field) => field.fmFieldName === 'Order Number')!;
  // The controller is left out, so the rule cannot be kept and the switch says why.
  expect(review.blocked.join(' ')).toContain('Category');
  expect(order.showWhen).toBeUndefined();
  expect(review.detail).toContain('Confirmation email turned off');
  expect(review.detail).toContain('After-submit script turned off');
  expect(draft.confirmation).toBeUndefined();
  expect(draft.postSubmitScript).toBeUndefined();
});

it('keeps a condition whose controller is paired', () => {
  const { definition } = supportTicketExample();
  const fields = definition.fields.map((field, index) => ({
    ...field,
    id: `field-${index}`,
    showWhen: field.showWhen ? { ...field.showWhen, fieldId: 'field-2' } : undefined
  }));
  const proposed = intakeDefinitionSchema.parse({ ...definition, fields });
  const pairs: StarterPair[] = definition.fields.map((field, index) => ({
    inputId: field.id,
    targetId: fields[index]!.id
  }));
  const review = prepareStarterSwitch(definition, proposed, true, pairs);

  expect(intakeDefinitionSchema.parse(review.definition).fields[3]?.showWhen).toEqual({
    fieldId: 'field-2',
    equals: 'An order'
  });
  expect(review.blocked).toEqual([]);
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
  const pairs: StarterPair[] = previous.fields
    .slice(1)
    .map((field, index) => ({ inputId: field.id, targetId: proposed.fields[index]!.id }));
  expect(prepareStarterSwitch(previous, proposed, true, pairs).detail).toContain(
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
  const { detail, review } = prepareStarterSwitch(previous, proposed, true);
  expect(detail).toContain('Staff calendar turned off.');
  expect(detail).toContain('Staff dashboard turned off.');
  expect(detail).toContain('Staff timeline turned off.');
  // The developer is told what to look at again.
  expect(review.join(' ')).toContain('staff dashboard');
});

it('keeps a page that shows records only from accepting them', () => {
  const { definition } = supportTicketExample();
  const { definition: draft } = prepareStarterSwitch(
    { ...definition, recordUse: 'read-only' },
    definition,
    true
  );
  expect(draft.recordUse).toBe('read-only');
});

it('suggests a field for each question and never the same field twice', () => {
  const { definition } = supportTicketExample();
  const targets = targetsFor(definition);
  const suggestions = suggestStarterPairs(definition, targets);
  expect(suggestions).toHaveLength(definition.fields.length);
  expect(new Set(suggestions.map((item) => item.targetId)).size).toBe(suggestions.length);
  expect(suggestions.every((item) => item.reason === 'exact-name')).toBe(true);
});

it('pairs each question with a compatible field and keeps its own rules', () => {
  const { definition } = supportTicketExample();
  const targets = targetsFor(definition);
  const pairs: StarterPair[] = definition.fields.map((field, index) => ({
    inputId: field.id,
    targetId: targets[index]!.id
  }));
  const proposed = {
    ...definition,
    fields: targets.map((target) => ({
      id: target.id,
      fmFieldName: target.fmFieldName,
      label: target.fmFieldName,
      kind: target.kind,
      required: false,
      helpText: '',
      maxLength: 2000,
      ...(target.kind === 'select'
        ? {
            options: definition.fields.find((field) => field.fmFieldName === target.fmFieldName)
              ?.options
          }
        : {})
    }))
  } as typeof definition;
  const review = prepareStarterSwitch(definition, proposed, false, pairs);
  const draft = intakeDefinitionSchema.parse(review.definition);
  expect(review.blocked).toEqual([]);
  // The question keeps its own name, its choices and its validation.
  const category = draft.fields.find((field) => field.fmFieldName === 'Category')!;
  expect(category.label).toBe('What is the problem about?');
  expect(category.options).toEqual(['An order', 'My account', 'Something else']);
  expect(category.display).toBe('radio');
  // The steps come with the questions that are on them.
  const steps = { id: 'about', title: 'About you', description: '' };
  const onSteps = {
    ...definition,
    pages: [steps],
    fields: definition.fields.map((field) => ({ ...field, pageId: 'about' }))
  };
  const withSteps = prepareStarterSwitch(onSteps, { ...proposed, pages: [steps] }, false, pairs);
  const stepDraft = intakeDefinitionSchema.parse(withSteps.definition);
  expect(stepDraft.pages?.[0]?.title).toBe('About you');
  expect(stepDraft.fields.every((field) => field.pageId === 'about')).toBe(true);
  // The condition still names the question it names.
  const order = draft.fields.find((field) => field.fmFieldName === 'Order Number')!;
  expect(order.showWhen).toEqual({ fieldId: category.id, equals: 'An order' });
});

it('keeps the steps, the choices and the validation over a second switch', () => {
  const { definition } = supportTicketExample();
  const first = targetsFor(definition);
  const pairs: StarterPair[] = definition.fields.map((field, index) => ({
    inputId: field.id,
    targetId: first[index]!.id
  }));
  const proposed = {
    ...definition,
    fields: first.map((target, index) => ({
      ...definition.fields[index]!,
      id: target.id,
      fmFieldName: target.fmFieldName
    }))
  };
  const switched = prepareStarterSwitch(definition, proposed, false, pairs).definition;
  // The same form moves to another layout: the questions keep their rules.
  const second = switched.fields.map((field, index) => ({
    ...field,
    id: `other-${index + 1}`,
    fmFieldName: field.fmFieldName
  }));
  const secondPairs: StarterPair[] = switched.fields.map((field, index) => ({
    inputId: field.id,
    targetId: second[index]!.id
  }));
  const again = prepareStarterSwitch(switched, { ...switched, fields: second }, false, secondPairs);
  const draft = intakeDefinitionSchema.parse(again.definition);
  const category = draft.fields.find((field) => field.fmFieldName === 'Category')!;
  expect(category.options).toEqual(['An order', 'My account', 'Something else']);
  expect(category.label).toBe('What is the problem about?');
  const order = draft.fields.find((field) => field.fmFieldName === 'Order Number')!;
  expect(order.showWhen).toEqual({ fieldId: category.id, equals: 'An order' });
});

it('blocks a pairing the FileMaker field cannot hold', () => {
  const { definition } = supportTicketExample();
  const category = definition.fields.find((field) => field.id === 'category')!;
  const text = { id: 'field-1', fmFieldName: 'Notes', kind: 'text' as const };
  const fit = targetFits(category, text);
  expect(fit.ok).toBe(false);
  const proposed = {
    ...definition,
    fields: [{ ...text, label: 'Notes', required: false, helpText: '', maxLength: 2000 }]
  } as typeof definition;
  const review = prepareStarterSwitch(definition, proposed, false, [
    { inputId: 'category', targetId: 'field-1' }
  ]);
  expect(review.blocked.join(' ')).toContain('value list');
  expect(review.blocked.join(' ')).toContain('Category');
});

it('turns the record pages, the access and the follow-ups of the sample off for review', () => {
  const { definition } = supportTicketExample();
  definition.views = {
    list: { fields: ['name', 'email'], filter: [], access: 'public', pageSize: 20 },
    detail: { fields: ['name'], filter: [], access: 'public' },
    customerEmailFieldId: 'email'
  };
  definition.confirmation = { addressFieldId: 'email', subject: 'Thanks', body: 'Thanks' };
  definition.postSubmitScript = { name: 'After the ticket' };
  const targets = targetsFor(definition);
  const pairs: StarterPair[] = definition.fields.map((field, index) => ({
    inputId: field.id,
    targetId: targets[index]!.id
  }));
  const proposed = {
    ...definition,
    fields: targets.map((target, index) => ({
      ...definition.fields[index]!,
      id: target.id,
      fmFieldName: target.fmFieldName
    }))
  };
  const review = prepareStarterSwitch(definition, proposed, false, pairs);
  const draft = intakeDefinitionSchema.parse(review.definition);
  // The record pages, the customer access and the follow-ups of a sample never carry over on
  // their own: they are off, and the developer is told to look at each one.
  expect(draft.views).toBeUndefined();
  expect(draft.confirmation).toBeUndefined();
  expect(draft.postSubmitScript).toBeUndefined();
  expect(review.review.join(' ')).toContain('record list');
  expect(review.review.join(' ')).toContain('record detail page');
  expect(review.review.join(' ')).toContain('Customer sign-in');
  expect(review.review.join(' ')).toContain('confirmation email');
  expect(review.review.join(' ')).toContain('after-submit script');
  expect(review.detail).toContain('Record list turned off.');
  expect(review.detail).toContain('Confirmation email turned off.');
});

it('keeps a question that is left out out of the record and off the record pages', () => {
  const { definition } = supportTicketExample();
  const targets = targetsFor(definition);
  const pairs: StarterPair[] = definition.fields
    .filter((field) => field.id !== 'order')
    .map((field) => ({
      inputId: field.id,
      targetId: targets.find((target) => target.fmFieldName === field.fmFieldName)!.id
    }));
  const kept = definition.fields.filter((field) => field.id !== 'order');
  const proposed = {
    ...definition,
    fields: kept.map((field) => ({
      ...field,
      id: targets.find((target) => target.fmFieldName === field.fmFieldName)!.id,
      fmFieldName: field.fmFieldName
    }))
  };
  const review = prepareStarterSwitch(definition, proposed, false, pairs);
  const draft = intakeDefinitionSchema.parse(review.definition);
  expect(draft.fields.map((field) => field.fmFieldName)).not.toContain('Order Number');
  expect(JSON.stringify(draft)).not.toContain('Order Number');
  // A crafted answer for the question that was left out never reaches the record.
  const submitted = validateIntakeSubmission(draft, { order: 'An order' });
  expect(submitted.valid).toBe(false);
});
