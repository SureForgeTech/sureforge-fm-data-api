/**
 * Guards and list helpers shared by the layout and script parsers. Both walk a mixed-shape payload
 * the Data API returns and keep names exactly as they arrived, so they agree on what counts as an
 * object and on how a name is recorded once.
 */

/** The value as a plain object, or undefined when it is null, an array or a primitive. */
export function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  return value as Record<string, unknown>;
}

/** Appends `name` to `target` only the first time it is seen. */
export function pushUnique(target: string[], seen: Set<string>, name: string): void {
  if (seen.has(name)) {
    return;
  }

  seen.add(name);
  target.push(name);
}
