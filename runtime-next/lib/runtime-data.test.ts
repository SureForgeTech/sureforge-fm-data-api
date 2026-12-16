import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { layoutDefinitionSchema } from '@fmweb/shared';
import { eventRegistrationExample } from './registration-example';
import { resolvePortalRows } from './runtime-data';

const base = eventRegistrationExample().layout;
const template = base.objects[0]!;
const layout = (contexts: string[]) =>
  layoutDefinitionSchema.parse({
    ...base,
    objects: contexts.map((relatedContext) => ({
      ...template,
      id: randomUUID(),
      type: 'portal',
      relatedContext
    }))
  });
const record = (portalData: Record<string, Array<Record<string, unknown>>>) => ({
  recordId: 'r1',
  fieldData: {},
  portalData
});

describe('portal rows on a record', () => {
  it('gives each portal without a context key its own rows, not the first portal rows', () => {
    const parsed = layout(['', '']);
    const [first, second] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(parsed, record({ A: [{ n: 1 }], B: [{ n: 2 }] }));
    expect(rows![first!]!).toEqual([{ n: 1 }]);
    expect(rows![second!]!).toEqual([{ n: 2 }]);
  });

  it('keeps the exact context match first, and two portals may share it', () => {
    const parsed = layout(['Orders', 'Orders']);
    const [first, second] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(parsed, record({ Orders: [{ n: 1 }], Other: [{ n: 2 }] }));
    expect(rows![first!]!).toEqual([{ n: 1 }]);
    expect(rows![second!]!).toEqual([{ n: 1 }]);
  });

  it('does not hand an exact-matched portal rows to an unnamed portal', () => {
    const parsed = layout(['Orders', '']);
    const [named, unnamed] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(parsed, record({ Orders: [{ n: 1 }], Other: [{ n: 2 }] }));
    expect(rows![named!]).toEqual([{ n: 1 }]);
    expect(rows![unnamed!]).toEqual([{ n: 2 }]);
  });

  it('gives the unnamed portal its own rows when it comes first', () => {
    const parsed = layout(['', 'Orders']);
    const [unnamed, named] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(parsed, record({ Orders: [{ n: 1 }], Other: [{ n: 2 }] }));
    expect(rows![unnamed!]).toEqual([{ n: 2 }]);
    expect(rows![named!]).toEqual([{ n: 1 }]);
  });

  it('does not repeat a named portal rows across two unnamed portals', () => {
    const parsed = layout(['', 'Orders', '']);
    const [first, named, second] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(
      parsed,
      record({ Orders: [{ n: 1 }], A: [{ n: 2 }], B: [{ n: 3 }] })
    );
    expect(rows![first!]).toEqual([{ n: 2 }]);
    expect(rows![named!]).toEqual([{ n: 1 }]);
    expect(rows![second!]).toEqual([{ n: 3 }]);
  });

  it('leaves a named portal with no matching rows empty instead of taking another portal rows', () => {
    const parsed = layout(['Missing', '']);
    const [named, unnamed] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(parsed, record({ Other: [{ n: 1 }] }));
    expect(rows![named!]).toBeUndefined();
    expect(rows![unnamed!]).toEqual([{ n: 1 }]);
  });

  it('does the same when the unnamed portal comes first', () => {
    const parsed = layout(['', 'Missing']);
    const [unnamed, named] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(parsed, record({ Other: [{ n: 1 }] }));
    expect(rows![unnamed!]).toEqual([{ n: 1 }]);
    expect(rows![named!]).toBeUndefined();
  });

  it('treats a named context whose value is not rows as unusable', () => {
    const parsed = layout(['Missing', '']);
    const [named, unnamed] = parsed.objects.map((object) => object.id);
    const rows = resolvePortalRows(parsed, {
      recordId: 'r1',
      fieldData: {},
      portalData: { Missing: 'not rows', Other: [{ n: 1 }] }
    } as never);
    expect(rows![named!]).toBeUndefined();
    expect(rows![unnamed!]).toEqual([{ n: 1 }]);
  });

  it('still falls back to the only array for a single portal', () => {
    const parsed = layout(['']);
    const rows = resolvePortalRows(parsed, record({ Whatever: [{ n: 1 }] }));
    expect(rows![parsed.objects[0]!.id]!).toEqual([{ n: 1 }]);
  });
});
