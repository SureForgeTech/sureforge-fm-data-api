import type { IntakeDefinition } from '@fmweb/shared';

import { withoutSignInWording } from './sourceChange';

/** Review a saved sample moving to FileMaker fields. Rebuild the saved sample's
 * conditions from exact field matches because field IDs can differ. */
export function prepareStarterSwitch(
  previous: IntakeDefinition,
  proposed: IntakeDefinition,
  sameLayout: boolean
): { definition: IntakeDefinition; detail: string } {
  const matches = new Map<string, IntakeDefinition['fields'][number]>();
  if (sameLayout) {
    for (const old of previous.fields) {
      const next = proposed.fields.find(
        (field) =>
          field.fmFieldName === old.fmFieldName && (field.kind === 'file') === (old.kind === 'file')
      );
      if (next) matches.set(old.id, next);
    }
  }
  const lines: string[] = [];
  const list = (label: string, names: string[]) => {
    if (names.length)
      lines.push(label + ' — ' + names.map((name) => JSON.stringify(name)).join(', '));
  };
  if (previous.title !== proposed.title) list('New title', [proposed.title]);
  const kept = new Set(matches.values());
  const omitted = previous.fields.filter((field) => !matches.has(field.id));
  list(
    'Retained fields',
    [...kept].map((field) => field.fmFieldName)
  );
  list(
    'New fields',
    proposed.fields.filter((field) => !kept.has(field)).map((field) => field.fmFieldName)
  );
  list(
    'Removed inputs',
    omitted.map((field) => field.fmFieldName)
  );
  list(
    'Removed choices',
    omitted.filter((field) => field.kind === 'select').map((field) => field.fmFieldName)
  );
  const conditions = new Map<string, NonNullable<IntakeDefinition['fields'][number]['showWhen']>>();
  const removedConditions: string[] = [];
  for (const field of previous.fields) {
    if (!field.showWhen) continue;
    const next = matches.get(field.id);
    const controller = matches.get(field.showWhen.fieldId);
    if (next && controller) conditions.set(next.id, { ...field.showWhen, fieldId: controller.id });
    else removedConditions.push(field.fmFieldName);
  }
  list('Removed conditions', removedConditions);
  list(
    'Changed required setting',
    previous.fields
      .filter((field) => {
        const next = matches.get(field.id);
        return next && next.required !== field.required;
      })
      .map((field) => field.fmFieldName)
  );
  const pages = proposed.pages?.filter((page) =>
    proposed.fields.some((field) => field.pageId === page.id)
  );
  list(
    'Removed steps',
    (previous.pages ?? []).flatMap((page, index) => {
      if (pages?.some((next) => next.id === page.id)) return [];
      return [page.title.trim() ? `Step ${index + 1} — ${page.title}` : `Step ${index + 1}`];
    })
  );
  if (previous.views?.list) lines.push('Record list turned off.');
  if (previous.views?.detail) lines.push('Record detail page turned off.');
  if (previous.views?.customerEmailFieldId)
    lines.push(
      'Customer sign-in turned off. To set it up with your own fields, use Choose a Template.'
    );
  if (previous.staffDashboard && !proposed.staffDashboard)
    lines.push('Staff dashboard turned off.');
  if (previous.staffTimeline && !proposed.staffTimeline) lines.push('Staff timeline turned off.');
  if (previous.staffCalendar && !proposed.staffCalendar) lines.push('Staff calendar turned off.');
  if (previous.confirmation) lines.push('Confirmation email turned off.');
  if (previous.postSubmitScript) lines.push('After-submit script turned off.');
  if (previous.related?.length) lines.push('Related rows turned off.');

  const fields = proposed.fields.map((field) => {
    const showWhen = conditions.get(field.id);
    return showWhen || field.showWhen ? { ...field, showWhen } : field;
  });
  // Never transfer publication or follow-up permissions from a synthetic layout.
  const definition: IntakeDefinition = {
    ...proposed,
    fields,
    pages,
    // A page that shows records only must not start accepting them because its fields changed.
    recordUse: previous.recordUse,
    views: undefined,
    confirmation: undefined,
    postSubmitScript: undefined,
    related: undefined
  };
  return {
    definition: previous.views?.customerEmailFieldId
      ? withoutSignInWording(definition)
      : definition,
    detail: lines.join('\n')
  };
}
