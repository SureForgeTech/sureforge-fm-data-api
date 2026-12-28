import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eventRegistrationExample } from '@fmweb/shared';
import { changePortalRelease } from '../../src/services/fmWebReleases';

const enforcement = [
  'lib/portal-views.ts',
  'lib/portal-source.ts',
  'lib/filemaker-data-api.ts',
  'lib/customer-session.ts',
  'app/portal/[id]/page.tsx',
  'app/portal/[id]/record/[recordId]/page.tsx',
  'app/api/portal/[id]/route.ts',
  'app/api/portal/[id]/record/[recordId]/route.ts',
  'app/api/portal/[id]/sign-in/route.ts',
  'lib/preview-security.ts',
  'lib/mail.ts',
  'app/portal/[id]/customer-sign-in.tsx',
  'lib/intake-registry.ts',
  'shared/src/index.ts',
  'shared/src/intake.ts'
];
const recordRoutes = [
  'app/api/intake/[id]/route.ts',
  'app/api/intake/[id]/validate-page/route.ts',
  'app/api/intake/[id]/upload/route.ts',
  'app/api/staff/[id]/route.ts'
];
const template = new Map(
  [
    'package.json',
    'shared/package.json',
    'app/api/health/route.ts',
    ...enforcement,
    ...recordRoutes
  ].map((name) => [name, Buffer.from(`// shipped ${name}\n`)] as const)
);
const example = eventRegistrationExample();
const layout = {
  ...example.layout,
  id: 'dacaaabb-1111-4111-8111-111111111111',
  fmLayoutName: ' Registrations '
};
const definition = {
  ...example.definition,
  layoutId: layout.id,
  views: { customerEmailFieldId: 'email', list: { fields: ['name'], access: 'customer' } }
};
const site = { id: 'test', profileId: 'test-profile', database: 'Test DB' };
const contract = {
  'DEPLOY.md': '# Publishing this portal\n',
  '.env.example': 'FMWEB_DATA_PASSWORD=\n'
};
const prepare = { kind: 'prepare' as const, formIds: [definition.id], template };
let root: string;
let generated: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'fmweb-customer-release-'));
  generated = path.join(root, '.fmweb/generated');
  const files = [
    ...[...template].map(([name, bytes]) => ['runtime-next/' + name, bytes] as const),
    [`intakes/${definition.id}.intake.json`, JSON.stringify(definition)],
    [`intake-layouts/${layout.id}.layout.json`, JSON.stringify(layout)]
  ] as const;
  for (const [name, bytes] of files) {
    const file = path.join(generated, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it.each(enforcement)(
  'refuses to publish a customer form when %s has one local edit',
  async (name) => {
    const approve = vi.fn(async () => contract);
    await writeFile(path.join(generated, 'runtime-next', name), '// local edit\n');
    await expect(changePortalRelease(root, site, { ...prepare, approve })).rejects.toThrow(
      `Customer record pages need the shipped portal runtime. Restore ${name}, regenerate, and prepare the portal again.`
    );
    expect(approve).not.toHaveBeenCalled();
  }
);

it('refuses an edited enforcement file when the form has only a customer detail page', async () => {
  await writeFile(
    path.join(generated, `intakes/${definition.id}.intake.json`),
    JSON.stringify({
      ...definition,
      views: { customerEmailFieldId: 'email', detail: definition.views.list }
    })
  );
  await writeFile(path.join(generated, 'runtime-next/lib/customer-session.ts'), '// local edit\n');
  const approve = vi.fn(async () => contract);
  await expect(changePortalRelease(root, site, { ...prepare, approve })).rejects.toThrow(
    'Customer record pages need the shipped portal runtime. Restore lib/customer-session.ts, regenerate, and prepare the portal again.'
  );
  expect(approve).not.toHaveBeenCalled();
});

it('publishes a customer form when every enforcement file matches', async () => {
  const approve = vi.fn(async () => contract);
  await expect(changePortalRelease(root, site, { ...prepare, approve })).resolves.toHaveProperty(
    'directory'
  );
  expect(approve).toHaveBeenCalledWith(
    [
      expect.objectContaining({
        definition: expect.objectContaining({
          views: expect.objectContaining({ customerEmailFieldId: 'email' })
        })
      })
    ],
    false
  );
});

it('refuses to promote a customer archive against a different shipped enforcement file', async () => {
  await changePortalRelease(root, site, { ...prepare, approve: async () => contract });
  const current = new Map(template).set(
    'lib/customer-session.ts',
    Buffer.from('// changed shipped file\n')
  );
  const approve = vi.fn(async () => undefined);
  await expect(
    changePortalRelease(
      root,
      { ...site, id: 'live' },
      {
        kind: 'promote',
        from: 'test',
        template: current,
        approve
      }
    )
  ).rejects.toThrow('Restore lib/customer-session.ts');
  expect(approve).not.toHaveBeenCalled();
});

it('fails closed if the shipped enforcement list omits a required file', async () => {
  const missing = new Map(template);
  missing.delete('app/api/portal/[id]/sign-in/route.ts');
  await rm(path.join(generated, 'runtime-next/app/api/portal/[id]/sign-in'), { recursive: true });
  await expect(
    changePortalRelease(root, site, {
      ...prepare,
      template: missing,
      approve: async () => contract
    })
  ).rejects.toThrow('Restore app/api/portal/[id]/sign-in/route.ts');
});

it.each([...recordRoutes, 'lib/intake-registry.ts', 'shared/src/intake.ts'])(
  'refuses to publish a page that shows records only when %s has one local edit',
  async (name) => {
    await writeFile(
      path.join(generated, `intakes/${definition.id}.intake.json`),
      JSON.stringify({ ...definition, views: undefined, recordUse: 'read-only' })
    );
    await writeFile(path.join(generated, 'runtime-next', name), '// local edit\n');
    const approve = vi.fn(async () => contract);
    await expect(changePortalRelease(root, site, { ...prepare, approve })).rejects.toThrow(
      `A page that shows records only needs the shipped portal runtime. Restore ${name}, regenerate, and prepare the portal again.`
    );
    expect(approve).not.toHaveBeenCalled();
  }
);
