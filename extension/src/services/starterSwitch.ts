import type { IntakeDefinition } from '@fmweb/shared';

/** Only for a saved built-in sample moving to a FileMaker layout. The ordinary field
 * picker assigns new positional IDs, even for exact matches on the same layout. */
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
  list(
    'Removed conditions',
    previous.fields
      .filter(
        (field) =>
          field.showWhen && (!matches.has(field.id) || !matches.has(field.showWhen.fieldId))
      )
      .map((field) => field.fmFieldName)
  );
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
  if (previous.confirmation) lines.push('Confirmation email turned off.');
  if (previous.postSubmitScript) lines.push('After-submit script turned off.');
  if (previous.related?.length) lines.push('Related rows turned off.');

  const fields = proposed.fields.map((field) => {
    if (!field.showWhen) return field;
    const controller = matches.get(field.showWhen.fieldId);
    return {
      ...field,
      showWhen: controller ? { ...field.showWhen, fieldId: controller.id } : undefined
    };
  });
  // Never transfer publication or follow-up permissions from a synthetic layout.
  return {
    definition: {
      ...proposed,
      fields,
      pages,
      views: undefined,
      confirmation: undefined,
      postSubmitScript: undefined,
      related: undefined
    },
    detail: lines.join('\n')
  };
}
