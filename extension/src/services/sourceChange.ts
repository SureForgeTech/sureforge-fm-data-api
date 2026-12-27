import type { IntakeDefinition, IntakeField } from '@fmweb/shared';

/** The form without the template's own words about signing in, for when it has no sign-in. */
export function withoutSignInWording(definition: IntakeDefinition): IntakeDefinition {
  return {
    ...definition,
    // Only the matcher's own words: a sample's text must stay whole, because the published page
    // recognizes it and shows the real wording instead.
    description: definition.description.replace(/, or sign in to see [^.]*/, ''),
    fields: definition.fields.map((field) => ({
      ...field,
      helpText: field.helpText.replace(/\s*You sign in with this address[^.]*\./, '').trim()
    }))
  };
}

/**
 * The newly picked fields under identifiers that are safe to use in the saved form. The picker
 * numbers fields by position, but record pages, customer sign-in and rules name fields by
 * identifier. So a field that was already on the form keeps its own, and a new field never takes
 * one that belonged to another: customers could otherwise be matched on the wrong address.
 */
export function fieldsForSavedForm(
  previous: IntakeDefinition,
  picked: readonly IntakeField[],
  sameLayout: boolean
): IntakeField[] {
  const taken = new Set([
    ...previous.fields.map((field) => field.id),
    ...(previous.related ?? []).map((group) => group.id)
  ]);
  const used = new Set([...taken, ...picked.map((field) => field.id)]);
  let next = 1;
  const fresh = (): string => {
    while (used.has(`field-${next}`)) next++;
    used.add(`field-${next}`);
    return `field-${next}`;
  };
  return picked.map((field) => {
    const existing = sameLayout
      ? previous.fields.find(
          (item) =>
            item.fmFieldName === field.fmFieldName &&
            (item.kind === 'file') === (field.kind === 'file')
        )
      : undefined;
    // Chosen for the signature just now: an upload already on the form becomes the signature box.
    if (existing && field.signature)
      return { ...existing, signature: true, accept: undefined, maxBytes: undefined };
    return existing ?? (taken.has(field.id) ? { ...field, id: fresh() } : field);
  });
}

/** Turn off whatever named a field the form no longer has, and say what was turned off. */
export function dropLostReferences(
  definition: IntakeDefinition,
  /** The fields before the change: the confirmation email may mention them. */
  before: readonly IntakeField[] = []
): {
  definition: IntakeDefinition;
  lost: string[];
} {
  const lost: string[] = [];
  const byId = new Map(definition.fields.map((field) => [field.id, field]));
  const kind = (id: string): IntakeField['kind'] | undefined => byId.get(id)?.kind;
  const plain = (id: string): boolean => byId.has(id) && kind(id) !== 'file';
  let next: IntakeDefinition = {
    ...definition,
    fields: definition.fields.map((field) => {
      const settled = { ...field };
      const controller = field.showWhen && byId.get(field.showWhen.fieldId);
      if (field.showWhen && (!controller || controller.showWhen)) {
        delete settled.showWhen;
        lost.push(`“${field.label}” is now always shown.`);
      }
      if (typeof field.readOnly === 'object' && !byId.has(field.readOnly.fieldId)) {
        // The rule that could unlock it is gone, so it stays locked until someone decides.
        settled.readOnly = 'always';
        lost.push(`Staff can no longer change “${field.label}”.`);
      }
      return settled;
    })
  };

  if (
    before.some((field) => field.signature) &&
    !definition.fields.some((field) => field.signature)
  )
    lost.push('The form no longer asks for a signature.');

  if (definition.pages) {
    const order = definition.pages.map((page) => page.id);
    next.pages = definition.pages.map((page, index) => {
      const jump = page.branch;
      if (
        !jump ||
        (byId.get(jump.fieldId)?.pageId === page.id && order.indexOf(jump.targetPageId) > index)
      )
        return page;
      lost.push(`The jump on step ${index + 1} is turned off.`);
      return { ...page, branch: undefined };
    });
  }

  if (definition.views) {
    const { list, detail, customerEmailFieldId: ownerId } = definition.views;
    const signIn = list?.access === 'customer' || detail?.access === 'customer';
    const owner = ownerId !== undefined && kind(ownerId) === 'email';
    /** A page that loses its rule would show records it was meant to keep back, so it goes. */
    const settle = <V extends NonNullable<typeof detail>>(view: V | undefined): V | undefined => {
      if (!view || (view.access === 'customer' && !owner)) return undefined;
      if (view.filter.some((rule) => !byId.has(rule.fieldId))) return undefined;
      const fields = view.fields.filter(plain);
      return fields.length ? { ...view, fields } : undefined;
    };
    const views = {
      ...(settle(list) ? { list: settle(list) } : {}),
      ...(settle(detail) ? { detail: settle(detail) } : {})
    } as NonNullable<IntakeDefinition['views']>;
    // Customers sign in from the list, so without it nobody could reach their record page.
    if (list?.access === 'customer' && !views.list && views.detail?.access === 'customer')
      delete views.detail;
    const stillSignIn = views.list?.access === 'customer' || views.detail?.access === 'customer';
    if (stillSignIn) views.customerEmailFieldId = ownerId;
    if (list && !views.list) lost.push('The record list is turned off.');
    if (detail && !views.detail) lost.push('The record detail page is turned off.');
    const columns = (view?: { fields: string[] }): number => view?.fields.length ?? 0;
    if (views.list && columns(views.list) < columns(list))
      lost.push('The record list shows fewer fields.');
    if (views.detail && columns(views.detail) < columns(detail))
      lost.push('The record detail page shows fewer fields.');
    if (views.list || views.detail) next.views = views;
    else delete next.views;
    if (signIn && !stillSignIn) {
      lost.push('Customer sign-in is turned off.');
      next = withoutSignInWording(next);
    }
  }

  const {
    staffDashboard: dashboard,
    staffTimeline: timeline,
    staffCalendar: calendar
  } = definition;
  if (
    dashboard &&
    (kind(dashboard.sumFieldId) !== 'number' ||
      !plain(dashboard.groupFieldId) ||
      (dashboard.filterFieldId !== undefined && !plain(dashboard.filterFieldId)))
  ) {
    delete next.staffDashboard;
    lost.push('The staff dashboard is turned off.');
  }
  if (
    timeline &&
    (!plain(timeline.labelFieldId) ||
      kind(timeline.startFieldId) !== 'date' ||
      kind(timeline.endFieldId) !== 'date')
  ) {
    delete next.staffTimeline;
    lost.push('The staff timeline is turned off.');
  }
  if (
    calendar &&
    (!plain(calendar.labelFieldId) ||
      kind(calendar.startFieldId) !== 'date' ||
      (calendar.endFieldId !== undefined && kind(calendar.endFieldId) !== 'date'))
  ) {
    delete next.staffCalendar;
    lost.push('The staff calendar is turned off.');
  }
  if (definition.confirmation && !plain(definition.confirmation.addressFieldId)) {
    delete next.confirmation;
    lost.push('The confirmation email is turned off.');
  } else if (definition.confirmation) {
    const { subject, body } = definition.confirmation;
    const gone = before.filter(
      ({ id }) => !byId.has(id) && (subject.includes(`{${id}}`) || body.includes(`{${id}}`))
    );
    const cleared = (text: string): string =>
      gone.reduce((result, { id }) => result.replaceAll(`{${id}}`, ''), text);
    if (gone.length) {
      // Left in place, visitors would read the braces, or a later field's answer.
      next.confirmation = {
        ...definition.confirmation,
        subject: cleared(subject).trim() || definition.title,
        body: cleared(body).trim() || definition.successMessage
      };
      lost.push(
        `The confirmation email no longer includes ${gone.map(({ label }) => `“${label}”`).join(', ')}.`
      );
    }
  }
  return { definition: next, lost };
}
