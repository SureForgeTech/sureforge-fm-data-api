import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventRegistrationExample } from './registration-example';
import { contactFormExample } from '@fmweb/shared';
import { PreviewIntakeRegistry } from './intake-registry';
let root: string;
const example = eventRegistrationExample();
const id = example.definition.id;
async function files(source = example) {
  await mkdir(path.join(root, 'intakes'));await mkdir(path.join(root, 'intake-layouts'));
  const form = path.join(root, 'intakes', `${id}.intake.json`);
  const layout = path.join(root, 'intake-layouts', `${source.layout.id}.layout.json`);
  await writeFile(form, JSON.stringify({ ...source.definition, title: 'Saved custom event' }));
  await writeFile(layout, JSON.stringify(source.layout));return { form, layout };
}
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'fmweb-registry-')); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
describe('private portal definition registry', () => {
  it('serves only exported forms in deployment, including explicitly saved starter IDs', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'test-value');
    const registry = new PreviewIntakeRegistry(root);
    expect(await registry.load(id)).toBeUndefined();
    const layout = { ...example.layout, id: 'dacaaabb-1111-4111-8111-111111111111', fmLayoutName: ' Registrations ' };
    await files({ definition: { ...example.definition, layoutId: layout.id }, layout });
    expect(await registry.load('feedback-request')).toBeUndefined();
    expect((await registry.load(id))?.definition.title).toBe('Saved custom event');
    expect((await registry.load(id))?.layout.fmLayoutName).toBe(' Registrations ');
  });
  it('blocks a saved Contact sample on a configured host and keeps its synthetic preview', async () => {
    const contact = contactFormExample();
    await mkdir(path.join(root, 'intakes'));
    await mkdir(path.join(root, 'intake-layouts'));
    await writeFile(path.join(root, 'intakes/contact-form.intake.json'), JSON.stringify({
      ...contact.definition, title: 'Edited copy'
    }));
    await writeFile(path.join(root, `intake-layouts/${contact.layout.id}.layout.json`), JSON.stringify(contact.layout));
    const preview = await new PreviewIntakeRegistry(root).load('contact-form');
    expect(preview?.layout.fmLayoutName).toBe('Contacts');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Mock DB');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'test-value');
    expect(await new PreviewIntakeRegistry(root).load('contact-form')).toBeUndefined();
  });
  it('loads built-in starter only when there is no saved intake folder', async () => {
    const registry = new PreviewIntakeRegistry(root);
    expect((await registry.load(id))?.definition.title).toBe(example.definition.title);
    for (const target of ['../escape', 'Unknown', 'a'.repeat(65), 'other']) expect(await registry.load(target)).toBeUndefined();
  });
  it('serves the feedback starter from the catalogue when nothing is saved', async () => {
    const registry = new PreviewIntakeRegistry(root);
    const loaded = await registry.load('feedback-request');
    expect(loaded?.definition.id).toBe('feedback-request');
    expect(loaded?.definition.title).toBe('Feedback or request form');
    expect(loaded?.layout.objects[0]).toMatchObject({ fmFieldName: ' Full Name ' });
  });
  it('serves a starter with no saved file even when another app is saved', async () => {
    await files();
    const registry = new PreviewIntakeRegistry(root);
    expect((await registry.load('feedback-request'))?.definition.id).toBe('feedback-request');
    expect((await registry.load(id))?.definition.title).toBe('Saved custom event');
    expect(await registry.load('other')).toBeUndefined();
  });
  it('loads saved mappings and branding, derives the view, and snapshots them until restart', async () => {
    const { form } = await files();const registry = new PreviewIntakeRegistry(root);
    const loaded = await registry.load(id);
    expect(loaded?.definition.title).toBe('Saved custom event');
    expect(loaded?.layout.objects[0]).toMatchObject({ fmFieldName: ' Full Name ', accessibleLabel: 'Your name' });
    await writeFile(form, '{}');expect(await registry.load(id)).toBe(loaded);
    expect(await new PreviewIntakeRegistry(root).load(id)).toBeUndefined();
  });
  it.each(['malformed', 'oversize', 'mismatch', 'live', 'mapping', 'missing', 'directory', 'formLink', 'layoutLink', 'folderLink'])('fails closed for %s definitions instead of hiding errors with the built-in form', async (kind) => {
    const { form, layout } = await files();
    if (kind === 'malformed') await writeFile(form, '{');
    if (kind === 'oversize') await writeFile(form, ' '.repeat(1048577));
    if (['mismatch', 'live', 'mapping'].includes(kind)) {
      const value = JSON.parse(await readFile(form, 'utf8'));
      if (kind === 'mismatch') value.id = 'other';
      if (kind === 'live') value.environmentId = 'production';
      if (kind === 'mapping') value.fields[0].fmFieldName = 'Unmapped';
      await writeFile(form, JSON.stringify(value));
    }
    if (kind === 'missing') await rm(layout);
    if (kind === 'directory') { await rm(form);await mkdir(form); }
    if (kind === 'formLink') { await rm(form);await symlink(layout, form); }
    if (kind === 'layoutLink') { await rm(layout);await symlink(form, layout); }
    if (kind === 'folderLink') { await rm(path.dirname(form), { recursive: true });await symlink(root, path.dirname(form), 'dir'); }
    expect(await new PreviewIntakeRegistry(root).load(id)).toBeUndefined();
  });
  it('does not let missing targets consume capacity or evict successful form snapshots', async () => {
    const registry = new PreviewIntakeRegistry(root);
    const loaded = await registry.load(id);
    for (let i = 0; i < 55; i++) await registry.load(`form-${i}`);
    expect(await registry.load('last')).toBeUndefined();expect(await registry.load(id)).toBe(loaded);
    await files();
    await writeFile(path.join(root, 'intakes', 'custom-event.intake.json'), JSON.stringify({ ...example.definition, id: 'custom-event' }));
    expect((await registry.load('custom-event'))?.definition.id).toBe('custom-event');
  });
});
