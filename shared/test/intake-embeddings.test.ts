import { describe, expect, it } from 'vitest';
import { EMPTY_INTAKE_EMBEDDINGS, normalizeFrameAncestor, parseIntakeEmbeddingManifest } from '../src/intake-embeddings';

describe('intake-embeddings.json manifest (#808)', () => {
  it('ships an empty default and normalizes exact HTTPS origins', () => {
    expect(EMPTY_INTAKE_EMBEDDINGS).toEqual({ version: 1, intakes: {} });
    const parsed = parseIntakeEmbeddingManifest(JSON.stringify({
      version: 1,
      intakes: {
        'contact-form': { frameAncestors: ['https://Parent-A.example:443/', 'https://parent-b.example:8443'] }
      }
    }));
    expect(parsed).toEqual({
      ok: true,
      manifest: {
        version: 1,
        intakes: {
          'contact-form': { frameAncestors: ['https://parent-a.example', 'https://parent-b.example:8443'] }
        }
      }
    });
  });

  it.each([
    ['remote plain HTTP', 'http://parent-a.example'],
    ['wildcard', 'https://*.example.com'],
    ['embedded wildcard', 'https://foo.*.example.com'],
    ['credentials', 'https://user:pw@parent-a.example'],
    ['path', 'https://parent-a.example/embed'],
    ['query', 'https://parent-a.example/?x=1'],
    ['fragment', 'https://parent-a.example/#frag'],
    ['ftp scheme', 'ftp://parent-a.example'],
    ['unparseable', 'https://'],
    ['whitespace padded', ' https://parent-a.example '],
    ['overlong', `https://${'a'.repeat(260)}.example`]
  ])('rejects %s origins', (_label, origin) => {
    expect(normalizeFrameAncestor(origin)).toBeUndefined();
    expect(parseIntakeEmbeddingManifest(JSON.stringify({
      version: 1,
      intakes: { 'contact-form': { frameAncestors: [origin] } }
    })).ok).toBe(false);
  });

  it('rejects duplicate normalized origins, empty lists, unknown keys, bad ids and oversized files', () => {
    const bad = [
      { version: 1, intakes: { 'contact-form': { frameAncestors: ['https://parent-a.example', 'https://parent-a.example/'] } } },
      { version: 1, intakes: { 'contact-form': { frameAncestors: [] } } },
      { version: 1, intakes: { 'Bad Id': { frameAncestors: ['https://parent-a.example'] } } },
      { version: 1, intakes: { 'contact-form': { frameAncestors: ['https://parent-a.example'], extra: true } } },
      { version: 2, intakes: {} },
      { version: 1, intakes: {}, extra: true }
    ];
    for (const value of bad) expect(parseIntakeEmbeddingManifest(JSON.stringify(value)).ok).toBe(false);
    expect(parseIntakeEmbeddingManifest('{"version":1,"intakes":{}}' + ' '.repeat(65536)).ok).toBe(false);
    expect(parseIntakeEmbeddingManifest('{bad json').ok).toBe(false);
  });
});

describe('intake-embeddings publisher/runtime parity', () => {
  it('accepts at most 50 embedded intakes, matching the runtime cap', () => {
    const make = (count: number) => JSON.stringify({
      version: 1,
      intakes: Object.fromEntries(Array.from({ length: count }, (_, i) => [
        `form-${i}`,
        { frameAncestors: ['https://parent-a.example'] }
      ]))
    });
    expect(parseIntakeEmbeddingManifest(make(50)).ok).toBe(true);
    expect(parseIntakeEmbeddingManifest(make(51)).ok).toBe(false);
  });

  it('preserves an explicitly named constructor intake as an own entry', () => {
    const parsed = parseIntakeEmbeddingManifest(JSON.stringify({
      version: 1,
      intakes: { constructor: { frameAncestors: ['https://parent-a.example'] } }
    }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(Object.hasOwn(parsed.manifest.intakes, 'constructor')).toBe(true);
      expect(Object.getOwnPropertyDescriptor(parsed.manifest.intakes, 'constructor')?.value).toEqual({ frameAncestors: ['https://parent-a.example'] });
    }
  });
});

describe('publisher/runtime __proto__ parity', () => {
  it.each(['null', '[]', '"text"', '42', 'true', '{}'])(
    'returns ok:false without throwing on non-manifest JSON %s',
    (text) => {
      expect(() => parseIntakeEmbeddingManifest(text)).not.toThrow();
      expect(parseIntakeEmbeddingManifest(text).ok).toBe(false);
    }
  );

  it('rejects an own __proto__ key in intakes just like the runtime parser', () => {
    const text = '{"version":1,"intakes":{"__proto__":{"frameAncestors":["https://parent-a.example"]}}}';
    expect(parseIntakeEmbeddingManifest(text).ok).toBe(false);
  });
});
