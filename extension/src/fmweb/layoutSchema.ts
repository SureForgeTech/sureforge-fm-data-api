import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import path from 'path';

import { migrateLayoutDefinition, type LayoutDefinition } from '@fmweb/shared/dist/layout-schema';

// Compatibility entry point for extension consumers; the shared package owns the schema.
export * from '@fmweb/shared/dist/layout-schema';

export async function readLayoutFile(filePath: string): Promise<LayoutDefinition> {
  const raw = await readFile(filePath, 'utf8');
  const seed = createHash('sha256').update(path.basename(filePath)).update('\0').update(raw);
  let index = 0;
  return migrateLayoutDefinition(JSON.parse(raw), () => {
    const hex = seed.copy().update(String(index++)).digest('hex');
    // Use a UUID v8 for the layout and each legacy object that needs an ID.
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  });
}
