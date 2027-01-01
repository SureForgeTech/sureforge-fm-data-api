import { intakeDefinitionSchema, type IntakeDefinition } from '@fmweb/shared';

/** A page as the saved form holds it: its identifier, its text and its optional jump. */
type SavedPage = NonNullable<IntakeDefinition['pages']>[number];

/** The pages of a form the editor can show, and where every field of it belongs. */
export interface EditorForm {
  /** The pages in display order, each on an identifier no other page uses. */
  pages: SavedPage[];
  /** The form as the editor shows it: the pages, fields and groups on their own pages. */
  definition: IntakeDefinition;
  /** The identifier of the page a field belongs to, by field id. */
  pageOfField: Map<string, string>;
  /** The identifier of the page a related group belongs to, by group id. */
  pageOfGroup: Map<string, string>;
  /** The identifiers two pages of the saved form shared, in the order they appeared. */
  shared: string[];
}

/**
 * The pages of a form the editor can show, with every page on an identifier of its own.
 *
 * A form saved with two pages sharing an identifier cannot be saved again - the schema
 * refuses it - and the saved form's own data cannot tell such a pair apart: both of them
 * hold the fields that name the shared identifier. The editor therefore gives the later page
 * an identifier of its own and hands it the field that came with it, so the form still opens
 * and still saves. A form with fewer fields than pages cannot give every page one; the page
 * that cannot keep a field of its own is folded into the page it shared the identifier with,
 * because the two of them are one page as far as the saved form is concerned.
 */
export function editorForm(definition: IntakeDefinition): EditorForm {
  const source = definition.pages ?? [];
  const fields = definition.fields ?? [];
  const related = definition.related ?? [];
  const shared: string[] = [];
  if (!source.length) {
    return {
      pages: [],
      definition,
      pageOfField: new Map(),
      pageOfGroup: new Map(),
      shared
    };
  }
  // The identifier every page is shown under: the first page of an identifier keeps it, a
  // later page that shares one is given an identifier of its own.
  const keeper = new Map<string, string>();
  const taken = new Set(source.map((page) => page.id));
  const shown = source.map((page) => {
    if (!keeper.has(page.id)) {
      keeper.set(page.id, page.id);
      return page.id;
    }
    if (!shared.includes(page.id)) shared.push(page.id);
    let number = 1;
    while (taken.has(`page-${number}`)) number += 1;
    const fresh = `page-${number}`;
    taken.add(fresh);
    return fresh;
  });
  // The pages of each identifier of the saved form, in display order.
  const groups = new Map<string, number[]>();
  source.forEach((page, index) => {
    groups.set(page.id, [...(groups.get(page.id) ?? []), index]);
  });
  // The fields that name each identifier of the saved form, in the order of the form.
  const fieldsOf = new Map<string, string[]>();
  for (const field of fields) {
    const id = field.pageId ?? '';
    fieldsOf.set(id, [...(fieldsOf.get(id) ?? []), field.id]);
  }
  // The page each field belongs to. The page that keeps an identifier holds the fields that
  // named it; a later page that shared the identifier takes the last of them with it, the
  // one such a page is added with.
  const pageOfField = new Map<string, string>();
  const folded = new Set<number>();
  for (const [originalId, indexes] of groups) {
    const groupFields = fieldsOf.get(originalId) ?? [];
    const [first, ...rest] = indexes;
    for (const fieldId of groupFields) pageOfField.set(fieldId, shown[first!]!);
    let spare = groupFields.length - 1;
    for (const index of rest) {
      if (spare < 0) {
        // The form has no field left for this page: it is one page with the one it shared
        // the identifier with, and it is shown as that one page.
        folded.add(index);
        continue;
      }
      const fieldId = groupFields[spare]!;
      spare -= 1;
      pageOfField.set(fieldId, shown[index]!);
    }
  }
  // The pages in display order. A page that was folded into the page it shared the
  // identifier with is not shown again.
  const pages: SavedPage[] = [];
  source.forEach((page, index) => {
    if (folded.has(index)) return;
    pages.push({ ...page, id: shown[index]! });
  });
  // A field the saved form could not place belongs to the first page, so the editor shows
  // it somewhere rather than nowhere.
  const firstPage = pages[0]?.id;
  for (const field of fields) {
    if (!pageOfField.has(field.id) && firstPage) pageOfField.set(field.id, firstPage);
  }
  const pageOfGroup = new Map<string, string>();
  for (const group of related) {
    const page = keeper.get(group.pageId ?? '') ?? firstPage;
    if (page) pageOfGroup.set(group.id, page);
  }
  const repaired: IntakeDefinition = {
    ...definition,
    pages,
    fields: fields.map((field) => ({
      ...field,
      pageId: pageOfField.get(field.id) ?? field.pageId
    })),
    ...(definition.related
      ? {
          related: related.map((group) => ({
            ...group,
            pageId: pageOfGroup.get(group.id) ?? group.pageId
          }))
        }
      : {})
  };
  // A jump that no longer holds together - its input moved off the page, or the page it
  // names is no longer a later page - is left out rather than kept broken: the form saves,
  // and the editor shows the page without a jump.
  const checked = intakeDefinitionSchema.safeParse(repaired);
  if (!checked.success) {
    const broken = new Set(
      checked.error.issues
        .filter((issue) => issue.path[0] === 'pages' && issue.path[2] === 'branch')
        .map((issue) => Number(issue.path[1]))
    );
    for (const index of broken) {
      const page = pages[index];
      if (page)
        pages[index] = { id: page.id, title: page.title, description: page.description };
    }
  }
  return {
    pages,
    definition: { ...repaired, pages },
    pageOfField,
    pageOfGroup,
    shared
  };
}
