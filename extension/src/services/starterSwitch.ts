import type { IntakeDefinition, IntakeField } from '@fmweb/shared';

import { withoutSignInWording } from './sourceChange';

/** One starter input and the FileMaker field it is paired with. */
export interface StarterPair {
  /** The starter input's own identifier. */
  inputId: string;
  /** The FileMaker field's identifier in the new layout. */
  targetId: string;
}

/** Why a FileMaker field was suggested for a starter input. */
export type StarterSuggestionReason = 'exact-name' | 'same-name' | 'same-kind';

/** A starter input and the FileMaker field it would fit. */
export interface StarterSuggestion {
  inputId: string;
  targetId: string;
  reason: StarterSuggestionReason;
}

/** What a starter input needs from the FileMaker field that answers it. */
export interface StarterTarget {
  id: string;
  fmFieldName: string;
  kind: IntakeField['kind'];
  options?: string[];
}

/** For comparing names only. The exact FileMaker name is what gets saved. */
function words(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Whether a FileMaker field can hold what this input collects. The answer names the field and
 * what is wrong with it, so a blocked pairing can be acted on instead of guessed at.
 */
/** The question as the developer knows it, with the FileMaker field it asks for. */
function question(input: IntakeField): string {
  return `“${input.label}” (the ${input.fmFieldName} field)`;
}

export function targetFits(
  input: IntakeField,
  target: StarterTarget
): { ok: true } | { ok: false; reason: string } {
  const name = target.fmFieldName;
  if (input.kind === 'file') {
    if (target.kind !== 'file')
      return {
        ok: false,
        reason: `${question(input)} uploads a file, and “${name}” is not a container field.`
      };
    return { ok: true };
  }
  if (input.kind === 'select') {
    if (target.kind !== 'select')
      return {
        ok: false,
        reason: `${question(input)} asks for one of several choices, and “${name}” is not a field with a value list.`
      };
    const missing = (input.options ?? []).filter(
      (option) => !(target.options ?? []).includes(option)
    );
    if (missing.length)
      return {
        ok: false,
        reason: `“${name}” does not offer ${missing.map((option) => `“${option}”`).join(', ')}, which ${question(input)} asks for.`
      };
    return { ok: true };
  }
  if (input.kind === 'number') {
    if (target.kind !== 'number')
      return {
        ok: false,
        reason: `${question(input)} collects a number, and “${name}” is not a number field.`
      };
    return { ok: true };
  }
  if (input.kind === 'date') {
    if (target.kind !== 'date')
      return {
        ok: false,
        reason: `${question(input)} collects a date, and “${name}” is not a date field.`
      };
    return { ok: true };
  }
  if (input.kind === 'email') {
    if (target.kind !== 'email' && target.kind !== 'text')
      return {
        ok: false,
        reason: `${question(input)} collects an email address, and “${name}” is not a text field.`
      };
    return { ok: true };
  }
  if (target.kind !== 'text' && target.kind !== 'textarea')
    return {
      ok: false,
      reason: `${question(input)} collects text, and “${name}” is not a text field.`
    };
  return { ok: true };
}

/**
 * One FileMaker field for each starter input that fits it, so the developer can confirm or
 * change it. A field is suggested once: the input it fits best keeps it.
 */
export function suggestStarterPairs(
  previous: IntakeDefinition,
  targets: readonly StarterTarget[]
): StarterSuggestion[] {
  const scored: {
    input: IntakeField;
    target: StarterTarget;
    reason: StarterSuggestionReason;
    score: number;
  }[] = [];
  previous.fields.forEach((input) => {
    for (const target of targets) {
      if (!targetFits(input, target).ok) continue;
      const inputWords = words(input.fmFieldName);
      const targetWords = words(target.fmFieldName);
      const exact = input.fmFieldName.trim() === target.fmFieldName.trim();
      const same = inputWords !== '' && inputWords === targetWords;
      // A field of the same kind is the weakest suggestion there is: it is offered, never assumed.
      const reason: StarterSuggestionReason = exact
        ? 'exact-name'
        : same
          ? 'same-name'
          : 'same-kind';
      const score = exact ? 300 : same ? 200 : 100;
      scored.push({ input, target, reason, score });
    }
  });
  scored.sort((a, b) => b.score - a.score);
  const suggestions: StarterSuggestion[] = [];
  const usedTargets = new Set<string>();
  const answered = new Set<string>();
  for (const item of scored) {
    if (answered.has(item.input.id) || usedTargets.has(item.target.id)) continue;
    answered.add(item.input.id);
    usedTargets.add(item.target.id);
    suggestions.push({ inputId: item.input.id, targetId: item.target.id, reason: item.reason });
  }
  return previous.fields
    .map((input) => suggestions.find((item) => item.inputId === input.id))
    .filter((item): item is StarterSuggestion => Boolean(item));
}

/** The starter input and the FileMaker field, with the starter's own rules kept. */
function mergedField(input: IntakeField, target: IntakeField): IntakeField {
  const merged: IntakeField = {
    ...target,
    // The starter's question, with the FileMaker field that answers it.
    kind: input.kind,
    label: input.label,
    helpText: input.helpText,
    required: input.required || target.required,
    maxLength: Math.min(input.maxLength, target.maxLength),
    display: undefined,
    options: undefined,
    validation: undefined,
    masked: undefined,
    signature: undefined,
    omitFromWrite: undefined,
    readOnly: undefined,
    showWhen: undefined,
    // The step the question was on comes with it.
    pageId: input.pageId
  };
  if (input.display) merged.display = input.display;
  if (input.options) merged.options = input.options;
  if (input.validation) merged.validation = input.validation;
  if (input.masked) merged.masked = true;
  if (input.signature) merged.signature = true;
  if (input.omitFromWrite) merged.omitFromWrite = true;
  if (input.readOnly) merged.readOnly = input.readOnly;
  return merged;
}

/** The outcome of a switch from the starter to another source. */
export interface StarterSwitch {
  /** The form to open in the editor. */
  definition: IntakeDefinition;
  /** What the switch changed, in plain words. */
  detail: string;
  /** What the developer must settle first. Empty when the switch can go on. */
  blocked: string[];
  /** The record pages, access and follow-ups the developer must look at. */
  review: string[];
}

/**
 * Move a starter form to another source. Every starter input is paired with a FileMaker field
 * the developer confirmed, or left out on purpose. The starter's own names, steps, validation,
 * choices and conditions come with it. Record pages, customer access and the follow-ups of a
 * synthetic sample are never carried over silently: they are turned off and named for review.
 */
export function prepareStarterSwitch(
  previous: IntakeDefinition,
  proposed: IntakeDefinition,
  sameLayout: boolean,
  pairs?: readonly StarterPair[]
): StarterSwitch {
  const blocked: string[] = [];
  const review: string[] = [];
  const inputs = new Map(previous.fields.map((field) => [field.id, field]));
  const targets = new Map(proposed.fields.map((field) => [field.id, field]));
  // Without confirmed pairings the starter's own exact names are the only ones that fit.
  const chosen: readonly StarterPair[] =
    pairs ??
    (sameLayout
      ? previous.fields.flatMap((field) => {
          const next = proposed.fields.find(
            (candidate) =>
              candidate.fmFieldName.trim() === field.fmFieldName.trim() &&
              (candidate.kind === 'file') === (field.kind === 'file')
          );
          return next ? [{ inputId: field.id, targetId: next.id }] : [];
        })
      : []);

  const paired = new Map<string, IntakeField>();
  const usedTargets = new Set<string>();
  for (const pair of chosen) {
    const input = inputs.get(pair.inputId);
    const target = targets.get(pair.targetId);
    if (!input || !target) {
      blocked.push('The pairing names a question or a field this form does not have.');
      continue;
    }
    if (usedTargets.has(target.id)) {
      blocked.push(`Two questions use the same FileMaker field “${target.fmFieldName}”.`);
      continue;
    }
    const fit = targetFits(input, target);
    if (!fit.ok) {
      blocked.push(fit.reason);
      continue;
    }
    usedTargets.add(target.id);
    paired.set(input.id, target);
  }

  // Each question keeps the identifier of the FileMaker field that answers it, and every rule
  // that names another question is pointed at the field that now holds that question.
  const mergedId = new Map<string, string>();
  for (const [inputId, target] of paired) mergedId.set(inputId, target.id);
  const fields: IntakeField[] = [];
  for (const input of previous.fields) {
    const target = paired.get(input.id);
    if (!target) continue;
    const merged = mergedField(input, target);
    // A question that named no step starts on the first one, so the form still saves.
    if (previous.pages) merged.pageId = input.pageId ?? previous.pages[0]!.id;
    const rule = input.showWhen;
    if (rule) {
      const controller = mergedId.get(rule.fieldId);
      if (controller) merged.showWhen = { ...rule, fieldId: controller };
      else
        blocked.push(
          `“${input.label}” is only asked when ${question(inputs.get(rule.fieldId) ?? input)} is “${rule.equals}”. That question is left out, so the rule cannot be kept. Pair it, or leave “${input.label}” out too.`
        );
    }
    fields.push(merged);
  }
  // A FileMaker field no question asks for is still on the form, on its own.
  for (const target of proposed.fields) {
    if (usedTargets.has(target.id)) continue;
    fields.push({ ...target });
  }
  if (!fields.length) {
    blocked.push('Pair at least one question with a FileMaker field, or leave the form as it is.');
  }

  // The steps come with the questions that are on them.
  const pages = previous.pages?.filter((page) => fields.some((field) => field.pageId === page.id));
  const mergedPages = pages?.map((page) => {
    const jump = page.branch;
    if (!jump) return page;
    const controller = mergedId.get(jump.fieldId);
    if (!controller) {
      blocked.push(
        `The jump on step “${page.title || 'untitled'}” needs a question that is left out. Pair it, or leave the jump out.`
      );
      return { ...page, branch: undefined };
    }
    return { ...page, branch: { ...jump, fieldId: controller } };
  });

  const lines: string[] = [];
  const list = (label: string, names: string[]) => {
    if (names.length)
      lines.push(label + ' — ' + names.map((name) => JSON.stringify(name)).join(', '));
  };
  if (previous.title !== proposed.title) list('New title', [proposed.title]);
  list(
    'Paired fields',
    previous.fields
      .filter((field) => paired.has(field.id))
      .map((field) => `${field.label} → ${paired.get(field.id)!.fmFieldName}`)
  );
  list(
    'New fields',
    proposed.fields.filter((field) => !usedTargets.has(field.id)).map((field) => field.fmFieldName)
  );
  list(
    'Left out',
    previous.fields.filter((field) => !paired.has(field.id)).map((field) => field.label)
  );
  list(
    'Removed choices',
    previous.fields
      .filter((field) => !paired.has(field.id) && field.kind === 'select')
      .map((field) => field.label)
  );
  list(
    'Changed required setting',
    previous.fields
      .filter((field) => {
        const next = paired.get(field.id);
        return next && next.required !== field.required;
      })
      .map((field) => field.label)
  );
  list(
    'Removed steps',
    (previous.pages ?? []).flatMap((page, index) => {
      if (mergedPages?.some((next) => next.id === page.id)) return [];
      return [page.title.trim() ? `Step ${index + 1} — ${page.title}` : `Step ${index + 1}`];
    })
  );

  // The record pages, customer access and the follow-ups of a synthetic sample never carry over
  // on their own: they are turned off, and the developer is told to set them up again.
  if (previous.views?.list) {
    review.push('The record list is turned off. Set it up again and choose who may open it.');
    lines.push('Record list turned off.');
  }
  if (previous.views?.detail) {
    review.push(
      'The record detail page is turned off. Set it up again and choose who may open it.'
    );
    lines.push('Record detail page turned off.');
  }
  if (previous.views?.customerEmailFieldId) {
    review.push(
      'Customer sign-in is turned off. Choose an email field of the form and turn customer access on again.'
    );
    lines.push(
      'Customer sign-in turned off. To set it up with your own fields, use Choose a Template.'
    );
  }
  if (previous.staffDashboard) {
    review.push('The staff dashboard is turned off. Set it up again over your own fields.');
    lines.push('Staff dashboard turned off.');
  }
  if (previous.staffTimeline) {
    review.push('The staff timeline is turned off. Set it up again over your own fields.');
    lines.push('Staff timeline turned off.');
  }
  if (previous.staffCalendar) {
    review.push('The staff calendar is turned off. Set it up again over your own fields.');
    lines.push('Staff calendar turned off.');
  }
  if (previous.confirmation) {
    review.push('The confirmation email is turned off. Set it up again over your own fields.');
    lines.push('Confirmation email turned off.');
  }
  if (previous.postSubmitScript) {
    review.push('The after-submit script is turned off. Set it up again over your own fields.');
    lines.push('After-submit script turned off.');
  }
  if (previous.related?.length) {
    review.push('Related rows are turned off. Set them up again over your own fields.');
    lines.push('Related rows turned off.');
  }

  const definition: IntakeDefinition = {
    ...proposed,
    fields,
    pages: mergedPages,
    // A page that shows records only must not start accepting them because its fields changed.
    recordUse: previous.recordUse,
    views: undefined,
    confirmation: undefined,
    postSubmitScript: undefined,
    related: undefined,
    staffDashboard: undefined,
    staffTimeline: undefined,
    staffCalendar: undefined
  };
  return {
    definition: previous.views?.customerEmailFieldId
      ? withoutSignInWording(definition)
      : definition,
    detail: lines.join('\n'),
    blocked,
    review
  };
}
