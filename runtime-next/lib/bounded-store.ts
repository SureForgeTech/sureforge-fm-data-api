/**
 * A bounded store that forgets its OLDEST entry at the bound - never everything at once, which
 * would hand an old key a second answer. The bound is a parameter so the rule is testable at
 * three, not only at a thousand.
 */
export class BoundedRemember<K, V> {
  private readonly held = new Map<K, V>();
  constructor(private readonly cap: number) {}
  get(key: K): V | undefined {
    return this.held.get(key);
  }
  set(key: K, value: V): void {
    if (!this.held.has(key) && this.held.size >= this.cap) {
      this.held.delete(this.held.keys().next().value!);
    }
    this.held.set(key, value);
  }
}
