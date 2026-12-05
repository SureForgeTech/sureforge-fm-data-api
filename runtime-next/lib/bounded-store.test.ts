import { describe, expect, it } from 'vitest';

import { BoundedRemember } from './bounded-store';

describe('the bounded store', () => {
  it('forgets its oldest entry at the bound and keeps the rest', () => {
    // The fail-before case (the review's P2): the rule was right but nothing reached the bound,
    // so the order it depends on could regress with every suite green. A store of three says the
    // same thing a store of a thousand does.
    const held = new BoundedRemember<string, number>(3);
    held.set('a', 1);held.set('b', 2);held.set('c', 3);
    // A replay of the oldest entry AT the bound keeps it: the store forgets only for a NEW key.
    // This is the case that holds the order the route depends on - a replay that evicts what it
    // is replaying hands that submission a second answer later.
    held.set('a', 1);
    expect(held.get('a')).toBe(1);
    expect(held.get('b')).toBe(2);
    expect(held.get('c')).toBe(3);
    // A NEW key at the bound forgets the oldest and keeps the rest.
    held.set('d', 4);
    expect(held.get('a')).toBeUndefined();
    expect(held.get('b')).toBe(2);
    expect(held.get('c')).toBe(3);
    expect(held.get('d')).toBe(4);
  });
});
