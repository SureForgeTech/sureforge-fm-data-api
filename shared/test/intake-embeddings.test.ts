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
