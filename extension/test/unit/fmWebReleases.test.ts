import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contactFormExample, eventRegistrationExample } from '@fmweb/shared';
import {
  changePortalRelease,
  describeReleaseForms,
  environmentId,
  publicOrigin
} from '../../src/services/fmWebReleases';

const fsReal = vi.hoisted(() => ({ rm: undefined as unknown }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  fsReal.rm = actual.rm;
  return { ...actual, rm: vi.fn(actual.rm as (...args: unknown[]) => unknown) };
});

const test = { id: 'test', profileId: 'test-profile', database: ' Test DB ' };
const live = {
  id: 'live',
  profileId: 'live-profile',
  database: ' Live DB ',
  publicUrl: 'https://portal.example'
};
const example = eventRegistrationExample();
const layout = {
  ...example.layout,
  id: 'dacaaabb-1111-4111-8111-111111111111',
  fmLayoutName: ' Registrations '
};
const definition = { ...example.definition, layoutId: layout.id };
const formName = 'intakes/' + definition.id + '.intake.json';
const layoutName = 'intake-layouts/' + layout.id + '.layout.json';
const template = new Map(
  ['package.json', 'shared/package.json', 'shared/src/index.ts', 'app/api/health/route.ts'].map(
    (name) => [name, Buffer.from(name)] as const
  )
);
const contract = {
  'DEPLOY.md': '# Publishing this portal\n',
  '.env.example': 'FMWEB_DATA_PASSWORD=\n'
};
const prepare = {
  kind: 'prepare' as const,
  formIds: [definition.id],
  template,
  approve: async () => contract
};

const approveExisting = async () => undefined;
const promoteFromTest = {
  kind: 'promote' as const,
  from: 'test',
  template,
  approve: approveExisting
};
const rollback = { kind: 'rollback' as const, template, approve: approveExisting };

describe('versioned portal bundles', () => {
  let root: string;
  let generated: string;
  let releases: string;
  let deploy: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'fmweb-releases-'));
    generated = path.join(root, '.fmweb/generated');
    releases = path.join(root, '.fmweb/releases/test');
    deploy = path.join(root, '.fmweb/deploy/test');
    for (const [name, bytes] of [
      ...[...template].map(([key, value]) => ['runtime-next/' + key, value] as const),
      [formName, JSON.stringify(definition)],
      [layoutName, JSON.stringify(layout)],
      ['runtime-next/.env.local', 'private'],
      ['runtime-next/shared/.env.local', 'private'],
      ['runtime-next/node_modules/local/index.js', 'private'],
      ['runtime-next/.next/cache/local', 'private'],
      ['intakes/unselected.intake.json', '{}']
    ] as const) {
      const file = path.join(generated, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
    }
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('requires approval of the exact archived mappings before replacing an active release', async () => {
    const previous = await changePortalRelease(root, live, prepare);
    const activeFile = path.join(previous.directory, 'deployment.json');
    const old = await readFile(activeFile);
    await changePortalRelease(root, test, prepare);

    // Review the source archive, even when the workspace form was edited afterwards.
    await writeFile(
      path.join(generated, layoutName),
      JSON.stringify({ ...layout, fmLayoutName: 'Other' })
    );
    const approve = vi.fn(async () => {
      throw new Error('Operator declined');
    });
    await expect(
      changePortalRelease(root, live, { kind: 'promote', from: 'test', template, approve })
    ).rejects.toThrow('Operator declined');
    expect(approve).toHaveBeenCalledWith([{ definition, layoutName: layout.fmLayoutName }], false);
    expect(await readFile(activeFile)).toEqual(old);

    await changePortalRelease(root, live, promoteFromTest);
    const current = await readFile(activeFile);
    await expect(
      changePortalRelease(root, live, { kind: 'rollback', template, approve })
    ).rejects.toThrow('Operator declined');
    expect(await readFile(activeFile)).toEqual(current);
  });

  it('discloses edited runtime bytes both before preparation and when promoting the archive', async () => {
    const target = 'runtime-next/app/api/health/route.ts';
    await writeFile(path.join(generated, target), '// Operator edit');
    const approve = vi.fn(async () => contract);
    await changePortalRelease(root, test, { ...prepare, approve });
    expect(approve).toHaveBeenCalledWith(expect.any(Array), true);
    await writeFile(path.join(generated, target), template.get('app/api/health/route.ts')!);
    const approveArchive = vi.fn(async () => undefined);
    const promoted = await changePortalRelease(root, live, {
      ...promoteFromTest,
      approve: approveArchive
    });
    expect(approveArchive).toHaveBeenCalledWith(expect.any(Array), true);
    expect(await readFile(path.join(promoted.directory, target), 'utf8')).toBe('// Operator edit');
  });

  it('refuses to activate older public blank filters and accepts the current filter runtime', async () => {
    const filterPath = 'lib/portal-views.ts';
    const older = new Map(template).set(filterPath, Buffer.from('// older runtime'));
    const current = new Map(template).set(filterPath, Buffer.from('// current runtime'));
    const existing = await changePortalRelease(root, live, prepare);
    const deployment = path.join(existing.directory, 'deployment.json');
    const before = await readFile(deployment);
    await writeFile(
      path.join(generated, formName),
      JSON.stringify({
        ...definition,
        views: {
          detail: {
            fields: ['name'],
            access: 'public',
            filter: [{ fieldId: 'session', equals: '' }]
          }
        }
      })
    );
    await mkdir(path.join(generated, 'runtime-next/lib'), { recursive: true });
    const filterFile = path.join(generated, 'runtime-next', filterPath);
    await writeFile(filterFile, older.get(filterPath)!);
    // An already prepared archive from a release that shipped the older runtime.
    await changePortalRelease(root, test, { ...prepare, template: older });
    const approve = vi.fn(async () => undefined);
    const promotion = { ...promoteFromTest, template: current, approve };
    await expect(changePortalRelease(root, live, promotion)).rejects.toThrow(
      /current portal filter runtime/
    );
    expect(approve).not.toHaveBeenCalled();
    expect(await readFile(deployment)).toEqual(before);
    await writeFile(filterFile, current.get(filterPath)!);
    await changePortalRelease(root, test, { ...prepare, template: current });
    await expect(changePortalRelease(root, live, promotion)).resolves.toMatchObject({
      version: '3'
    });
    expect(approve).toHaveBeenCalledOnce();
  });

  it('promotes the exact archived bytes, keeps destination settings external and restores previous bytes', async () => {
    await changePortalRelease(root, test, prepare);
    await changePortalRelease(root, live, promoteFromTest);
    const oldForm = await readFile(path.join(deploy, formName));
    const oldLayout = await readFile(path.join(deploy, layoutName));
    await writeFile(path.join(generated, formName), JSON.stringify(definition, null, 2));
    await writeFile(path.join(generated, layoutName), JSON.stringify(layout, null, 4));
    await changePortalRelease(root, test, prepare);
    const next = await changePortalRelease(root, live, promoteFromTest);
    expect(next.version).toBe('2');
    expect(await readFile(path.join(next.directory, formName))).not.toEqual(oldForm);
    expect(await readFile(path.join(next.directory, layoutName))).not.toEqual(oldLayout);
    expect(await readFile(path.join(next.directory, 'portal.meta.json'))).toEqual(
      await readFile(path.join(releases, '2/portal.meta.json'))
    );
    expect(
      JSON.parse(await readFile(path.join(next.directory, 'deployment.json'), 'utf8'))
    ).toMatchObject({
      environmentId: live.id,
      database: live.database,
      profileId: live.profileId,
      publicUrl: live.publicUrl
    });
    expect(await readdir(path.join(releases, '2'))).not.toContain('deployment.json');
    await rm(generated, { recursive: true });
    await changePortalRelease(root, live, rollback);
    expect(await readFile(path.join(next.directory, formName))).toEqual(oldForm);
    expect(await readFile(path.join(next.directory, layoutName))).toEqual(oldLayout);
    expect(await readdir(path.join(next.directory, 'intakes'))).toEqual([
      definition.id + '.intake.json'
    ]);
    expect((await readdir(path.join(next.directory, 'runtime-next'))).sort()).toEqual([
      'app',
      'package.json',
      'shared'
    ]);
    expect((await readdir(path.join(next.directory, 'runtime-next/shared'))).sort()).toEqual([
      'package.json',
      'src'
    ]);
  });

  it('rolls back re-promotions in activation order, including a previously seen version', async () => {
    for (let i = 0; i < 2; i++) {
      await changePortalRelease(root, test, prepare);
      await changePortalRelease(root, live, promoteFromTest);
    }
    await changePortalRelease(root, test, rollback);
    for (let i = 0; i < 2; i++) {
      expect((await changePortalRelease(root, live, promoteFromTest)).version).toBe('1');
    }
    expect((await changePortalRelease(root, live, rollback)).version).toBe('2');
    expect((await changePortalRelease(root, live, rollback)).version).toBe('1');
  });

  it('bounds history and rolls back by activation order after repeated prepares', async () => {
    for (let i = 1; i <= 6; i++)
      expect((await changePortalRelease(root, test, prepare)).version).toBe(String(i));
    expect((await readdir(releases)).sort()).toEqual(['2', '3', '4', '5', '6']);
    for (const version of ['5', '4', '3', '2']) {
      expect((await changePortalRelease(root, test, rollback)).version).toBe(version);
    }
    await expect(changePortalRelease(root, test, rollback)).rejects.toThrow(/previous/);
    expect((await changePortalRelease(root, test, prepare)).version).toBe('7');
  });

  it('preserves the deployment and history when multibyte settings exceed the byte limit', async () => {
    await changePortalRelease(root, test, prepare);
    const deployment = path.join(deploy, 'deployment.json');
    const previous = await readFile(deployment);
    const previousMeta = await readFile(path.join(deploy, 'portal.meta.json'));
    const oversized = { ...test, database: '界'.repeat(6000) };
    await expect(changePortalRelease(root, oversized, prepare)).rejects.toThrow(
      /deployment\.json exceeds/
    );
    expect(await readFile(deployment)).toEqual(previous);
    expect(await readFile(path.join(deploy, 'portal.meta.json'))).toEqual(previousMeta);
    expect(await readdir(releases)).toEqual(['1']);
    expect((await changePortalRelease(root, test, prepare)).version).toBe('2');
  });

  it('refuses an immutable collision and preserves unrelated deploy files', async () => {
    await changePortalRelease(root, test, prepare);
    const previous = await readFile(path.join(deploy, 'portal.meta.json'));
    await mkdir(path.join(releases, '2'));
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(/exists/);
    expect(await readdir(path.join(releases, '2'))).toEqual([]);
    expect(await readFile(path.join(generated, 'portal.meta.json'))).toEqual(previous);
    await writeFile(path.join(deploy, 'local.txt'), 'keep');
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow();
    expect(await readFile(path.join(deploy, 'local.txt'), 'utf8')).toBe('keep');
    expect(await readFile(path.join(deploy, 'portal.meta.json'))).toEqual(previous);
  });

  it('refreshes older default guides and publishes customized generated files', async () => {
    const first = await changePortalRelease(root, undefined, prepare);
    const guidePath = path.join(root, '.fmweb/deploy/.env.example');
    const name = 'runtime-next/shared/src/index.ts';
    await writeFile(guidePath, 'local changes');
    await writeFile(path.join(generated, name), 'customized runtime');
    const second = await changePortalRelease(root, undefined, prepare);
    expect(second.version).toBe('2');
    expect(await readFile(guidePath, 'utf8')).toBe(contract['.env.example']);
    expect(await readFile(path.join(second.directory, name), 'utf8')).toBe('customized runtime');
    expect(await readFile(path.join(root, '.fmweb/releases/default', first.version, name))).toEqual(
      template.get('shared/src/index.ts')
    );
  });

  it('unwinds a failed guide replacement after staging metadata and history', async () => {
    await changePortalRelease(root, undefined, prepare);
    const contract = path.join(root, '.fmweb/deploy/.env.example');
    await rm(contract);
    await mkdir(contract);
    await expect(changePortalRelease(root, undefined, prepare)).rejects.toThrow();
    expect(
      JSON.parse(await readFile(path.join(generated, 'portal.meta.json'), 'utf8')).version
    ).toBe('1');
    expect(await readdir(path.join(root, '.fmweb/releases/default'))).toEqual(['1']);
    expect(await readdir(contract)).toEqual([]);
  });

  it('keeps shipped route groups, dotted names, assets and the runtime lockfile through promotion', async () => {
    const names = [
      'app/(portal)/x.y.ts',
      'lib/form.defaults.json',
      'public/icon.svg',
      'package-lock.json'
    ];
    const shipped = new Map(template);
    for (const name of names) {
      const bytes = Buffer.from(name);
      shipped.set(name, bytes);
      const file = path.join(generated, 'runtime-next', name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
    }
    await changePortalRelease(root, test, { ...prepare, template: shipped });
    const promoted = await changePortalRelease(root, live, promoteFromTest);
    for (const name of names) {
      expect(await readFile(path.join(promoted.directory, 'runtime-next', name))).toEqual(
        shipped.get(name)
      );
    }
  });

  it('rejects a secondary saved Contact sample before approving or replacing an active release', async () => {
    await changePortalRelease(root, test, prepare);
    const before = await readFile(path.join(deploy, 'deployment.json'));
    const sample = contactFormExample();
    expect(sample.layout.fmLayoutName).toBe('Contacts');
    await writeFile(
      path.join(generated, 'intakes/contact-form.intake.json'),
      JSON.stringify({ ...sample.definition, title: 'Edited copy' })
    );
    await writeFile(
      path.join(generated, `intake-layouts/${sample.layout.id}.layout.json`),
      JSON.stringify(sample.layout)
    );
    const approve = vi.fn(async () => contract);
    await expect(
      changePortalRelease(root, test, {
        ...prepare,
        formIds: [definition.id, sample.definition.id],
        approve
      })
    ).rejects.toThrow(/contact-form.*Choose FileMaker fields/);
    expect(approve).not.toHaveBeenCalled();
    expect(await readFile(path.join(deploy, 'deployment.json'))).toEqual(before);
    expect(await readdir(releases)).toEqual(['1']);
  });

  it('activates only the bytes reviewed for every mapped form, with exact FileMaker names', async () => {
    const contact = contactFormExample();
    const mappedLayout = { ...contact.layout, id: randomUUID() };
    const mappedForm = { ...contact.definition, layoutId: mappedLayout.id };
    const contactLayoutFile = `intake-layouts/${mappedLayout.id}.layout.json`;
    await writeFile(path.join(generated, contactLayoutFile), JSON.stringify(mappedLayout));
    await writeFile(
      path.join(generated, 'intakes/contact-form.intake.json'),
      JSON.stringify(mappedForm)
    );
    const approve = vi.fn(async () => {
      await writeFile(
        path.join(generated, contactLayoutFile),
        JSON.stringify({
          ...mappedLayout,
          fmLayoutName: 'Unreviewed'
        })
      );
      return contract;
    });
    await changePortalRelease(root, test, {
      ...prepare,
      formIds: [definition.id, mappedForm.id],
      approve
    });
    expect(approve).toHaveBeenCalledWith(
      [
        { definition, layoutName: ' Registrations ' },
        { definition: mappedForm, layoutName: 'Contacts' }
      ],
      false
    );
    expect(
      JSON.parse(await readFile(path.join(deploy, contactLayoutFile), 'utf8')).fmLayoutName
    ).toBe('Contacts');
  });

  it('names added runtime paths and an unverified lockfile and preserves default activation', async () => {
    const active = await changePortalRelease(root, undefined, prepare);
    const previous = await readFile(path.join(active.directory, 'deployment.json'));
    await writeFile(path.join(generated, 'runtime-next/app/added.ts'), '// additional route');
    await writeFile(
      path.join(generated, 'runtime-next/package-lock.json'),
      JSON.stringify({
        name: 'synthetic-portal',
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name: 'synthetic-portal' } }
      })
    );
    await expect(changePortalRelease(root, undefined, prepare)).rejects.toThrow(
      /omit runtime paths "app\/added.ts", "package-lock.json"/
    );
    expect(await readFile(path.join(active.directory, 'deployment.json'))).toEqual(previous);
    expect(await readdir(path.join(root, '.fmweb/releases/default'))).toEqual(['1']);
  });

  it('refuses a locally changed shipped lockfile or an edited manifest paired with it', async () => {
    const name = 'package-lock.json';
    const lock = Buffer.from('{"lockfileVersion":3,"packages":{}}');
    const shipped = new Map(template).set(name, lock);
    const op = { ...prepare, template: shipped };
    const lockPath = path.join(generated, 'runtime-next', name);
    await writeFile(lockPath, lock);
    await changePortalRelease(root, test, op);
    const metaPath = path.join(deploy, 'portal.meta.json');
    const previous = await readFile(metaPath);
    await writeFile(lockPath, '{}');
    await expect(changePortalRelease(root, test, op)).rejects.toThrow(/verify "package-lock.json"/);
    await writeFile(lockPath, lock);
    await writeFile(path.join(generated, 'runtime-next/package.json'), '{}');
    await expect(changePortalRelease(root, test, op)).rejects.toThrow(/edited "package.json"/);
    expect(await readFile(metaPath)).toEqual(previous);
  });

  it('stops before activating if the template contains an unapproved path', async () => {
    const unsafe = new Map(template).set('.env.local', Buffer.from('private'));
    await expect(changePortalRelease(root, test, { ...prepare, template: unsafe })).rejects.toThrow(
      /Unsupported publishing template file/
    );
    expect(await readdir(releases)).toEqual([]);
  });

  it('reclaims a dead local owner only when no transaction needs recovery', async () => {
    const lock = path.join(root, '.fmweb/.portal-release-lock');
    const host = createHash('sha256').update(hostname()).digest('hex').slice(0, 16);
    await mkdir(lock);
    const checkOccupiedLock = (message: RegExp) =>
      expect(changePortalRelease(root, test, prepare)).rejects.toMatchObject({
        message: expect.stringMatching(message),
        cause: { code: 'EEXIST' }
      });
    await checkOccupiedLock(/needs inspection/);
    const otherHost = host === '0'.repeat(16) ? '1'.repeat(16) : '0'.repeat(16);
    const remoteOwner = path.join(lock, `owner-${otherHost}-1-${randomUUID()}`);
    await writeFile(remoteOwner, '');
    await checkOccupiedLock(/needs inspection/);
    await rm(remoteOwner);
    await writeFile(path.join(lock, `owner-${host}-${process.pid}-${randomUUID()}`), '');
    await checkOccupiedLock(/in progress/);
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process exited'), { code: 'ESRCH' });
    });
    try {
      await writeFile(path.join(lock, 'transaction'), 'backup');
      await expect(changePortalRelease(root, test, prepare)).rejects.toMatchObject({
        message: expect.stringMatching(/needs inspection/),
        cause: { code: 'ESRCH' }
      });
      expect(await readFile(path.join(lock, 'transaction'), 'utf8')).toBe('backup');
      await rm(path.join(lock, 'transaction'));
      expect((await changePortalRelease(root, test, prepare)).version).toBe('1');
    } finally {
      probe.mockRestore();
    }
  });

  it('refuses to reuse a version in another environment after generated metadata is lost', async () => {
    await changePortalRelease(root, test, prepare);
    await rm(path.join(generated, 'portal.meta.json'));
    await expect(changePortalRelease(root, live, prepare)).rejects.toThrow(/already exists/);
    expect(await readdir(releases)).toEqual(['1']);
    expect(await readdir(path.join(root, '.fmweb/deploy'))).toEqual(['test']);
  });

  it('describes the saved forms a release selection offers', async () => {
    const described = await describeReleaseForms(root, [
      definition.id,
      'missing-form',
      '../escape'
    ]);
    expect(described[0]).toMatchObject({
      id: definition.id,
      title: definition.title,
      layoutName: layout.fmLayoutName,
      fieldCount: definition.fields.length
    });
    // A form that is not there, and an id that is not a form id, come back without a layout.
    expect(described[1]).toEqual({ id: 'missing-form', title: 'missing-form' });
    expect(described[2]).toEqual({ id: '../escape', title: '../escape' });
    // A saved sample that still names no FileMaker layout is shown but cannot be bundled.
    await writeFile(
      path.join(generated, layoutName),
      JSON.stringify({ ...layout, fmLayoutName: undefined })
    );
    const unmapped = await describeReleaseForms(root, [definition.id]);
    expect(unmapped[0]).toMatchObject({ id: definition.id, title: definition.title });
    expect(unmapped[0]?.layoutName).toBeUndefined();
  });

  it('rejects malformed version and history metadata before replacing the active bundle', async () => {
    await changePortalRelease(root, test, prepare);
    const previous = await readFile(path.join(deploy, 'portal.meta.json'));
    await writeFile(path.join(generated, 'portal.meta.json'), '{"version":"../outside"}');
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow();
    await writeFile(
      path.join(deploy, 'deployment.json'),
      JSON.stringify({
        environmentId: 'test',
        history: [{ version: '../other', digest: '0'.repeat(64) }]
      })
    );
    await expect(changePortalRelease(root, test, rollback)).rejects.toThrow();
    expect(await readFile(path.join(deploy, 'portal.meta.json'))).toEqual(previous);
  });

  it.each(['.next', 'node_modules'])(
    'names %s built inside the active release, keeps it intact, and works again once it is moved away',
    async (name) => {
      await changePortalRelease(root, test, prepare);
      const active = path.join(deploy, 'runtime-next');
      const deployment = await readFile(path.join(deploy, 'deployment.json'));
      const files = (await readdir(active)).sort();
      const output = path.join(active, name);
      await mkdir(path.join(output, 'nested'), { recursive: true });
      await writeFile(path.join(output, name === '.next' ? 'BUILD_ID' : 'marker'), 'x');

      // The refusal names the folder and says what to do; nothing is removed or ignored.
      await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(
        new RegExp(`runtime-next/${name.replace('.', '\\.')}`)
      );
      expect(await readFile(path.join(deploy, 'deployment.json'))).toEqual(deployment);
      expect((await readdir(active)).sort()).toEqual([...files, name].sort());
      expect(
        await readFile(path.join(output, name === '.next' ? 'BUILD_ID' : 'marker'), 'utf8')
      ).toBe('x');
      expect((await readdir(releases)).sort()).toEqual(['1']);

      // Moving only that build output away is the whole recovery.
      await rm(output, { recursive: true, force: true });
      expect((await changePortalRelease(root, test, prepare)).version).toBe('2');
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a linked runtime folder before inspecting it for build output',
    async () => {
      await changePortalRelease(root, test, prepare);
      const runtime = path.join(deploy, 'runtime-next');
      const outside = path.join(root, 'host-copy');
      await mkdir(path.join(outside, '.next'), { recursive: true });
      await rm(runtime, { recursive: true });
      await symlink(outside, runtime);
      await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(/symlink|symbolic/i);
      expect((await readdir(outside)).sort()).toEqual(['.next']);
    }
  );

  it('still refuses an unrelated file in the active release', async () => {
    await changePortalRelease(root, test, prepare);
    const extra = path.join(deploy, 'runtime-next', 'app', 'extra.ts');
    await writeFile(extra, '// unrelated');
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(
      /Invalid portal release data/
    );
  });

  it.skipIf(process.platform === 'win32')(
    'still refuses a planted link in the active release',
    async () => {
      await changePortalRelease(root, test, prepare);
      await symlink(
        path.join(root, 'outside.ts'),
        path.join(deploy, 'runtime-next', 'app', 'link.ts')
      );
      await expect(changePortalRelease(root, test, prepare)).rejects.toThrow();
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a linked source or archive ancestor',
    async () => {
      await changePortalRelease(root, test, prepare);
      await rm(path.join(generated, formName));
      await symlink(path.join(deploy, formName), path.join(generated, formName));
      await expect(changePortalRelease(root, test, prepare)).rejects.toThrow();
      const outside = path.join(root, 'outside');
      await mkdir(outside);
      await symlink(outside, path.join(root, '.fmweb/releases/live'));
      await expect(changePortalRelease(root, live, promoteFromTest)).rejects.toThrow();
      expect(await readdir(outside)).toEqual([]);
      expect(await readdir(releases)).toEqual(['1']);
    }
  );

  it('refuses a roll-back whose archived bytes no longer match the recorded digest', async () => {
    await changePortalRelease(root, test, prepare);
    await changePortalRelease(root, live, promoteFromTest);
    await changePortalRelease(root, test, prepare);
    const active = await changePortalRelease(root, live, promoteFromTest);
    const before = await readFile(path.join(active.directory, 'portal.meta.json'));

    // Live now serves version 2 with version 1 archived behind it. Every retained archive is
    // re-read and re-hashed before a roll-back uses one, so a changed byte in the one it would
    // restore must refuse the operation for that reason - not as "no previous active release".
    await writeFile(
      path.join(root, '.fmweb/releases/live/1/runtime-next/package.json'),
      Buffer.from('tampered')
    );
    await expect(changePortalRelease(root, live, rollback)).rejects.toThrow(
      /Invalid portal release data/
    );
    // The active bundle still serves what it served before the refused roll-back.
    expect(await readFile(path.join(active.directory, 'portal.meta.json'))).toEqual(before);
  });
  it('refuses a roll-back whose archived target is gone', async () => {
    await changePortalRelease(root, test, prepare);
    await changePortalRelease(root, live, promoteFromTest);
    await changePortalRelease(root, test, prepare);
    const active = await changePortalRelease(root, live, promoteFromTest);
    const before = await readFile(path.join(active.directory, 'portal.meta.json'));

    // The roll-back target is the archived version 1. Without it the operation must fail where
    // the archive is read, not be treated as having no previous active release.
    await rm(path.join(root, '.fmweb/releases/live/1'), { recursive: true, force: true });
    await expect(changePortalRelease(root, live, rollback)).rejects.toThrow(/ENOENT/);
    expect(await readFile(path.join(active.directory, 'portal.meta.json'))).toEqual(before);
  });
  it('reports a completed release even when the staging folder cannot be removed', async () => {
    const real = fsReal.rm as typeof rm;
    const spy = vi.mocked(rm);
    // The only recursive removal in an operation is the staging folder's cleanup.
    spy.mockImplementation(async (target, options) => {
      if (options && typeof options === 'object' && 'recursive' in options && options.recursive) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      }
      return real(target, options);
    });
    try {
      const result = await changePortalRelease(root, test, prepare);
      expect(result.version).toBe('1');
      expect(await readdir(result.directory)).toContain('portal.meta.json');
    } finally {
      spy.mockImplementation(real as never);
    }
    // The folder that could not be removed stays under `.fmweb/` and blocks nothing.
    const base = path.join(root, '.fmweb');
    expect(
      (await readdir(base)).filter(
        (name) => name !== '.portal-release-lock' && name.startsWith('.portal-release-')
      )
    ).toHaveLength(1);
    expect((await changePortalRelease(root, test, prepare)).version).toBe('2');
  });

  it('reports a failed operation and releases the lock when its cleanup also fails', async () => {
    await changePortalRelease(root, test, prepare);
    // An unreadable deployment makes the next operation fail after its staging folder exists.
    await writeFile(
      path.join(deploy, 'deployment.json'),
      JSON.stringify({
        environmentId: 'test',
        history: [{ version: '../other', digest: '0'.repeat(64) }]
      })
    );
    const real = fsReal.rm as typeof rm;
    const spy = vi.mocked(rm);
    spy.mockImplementation(async (target, options) => {
      if (options && typeof options === 'object' && 'recursive' in options && options.recursive) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      }
      return real(target, options);
    });
    try {
      // The caller is told why the operation failed, not that its cleanup failed.
      await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(
        /Invalid portal release data/
      );
    } finally {
      spy.mockImplementation(real as never);
    }
    const base = path.join(root, '.fmweb');
    expect(
      (await readdir(base)).filter(
        (name) => name !== '.portal-release-lock' && name.startsWith('.portal-release-')
      )
    ).toHaveLength(1);
    // The lock was released, so nothing reports another release in progress.
    expect(await readdir(base)).not.toContain('.portal-release-lock');
  });
  it.each(['../live', 'live/path', 'a\\b', 'NUL', 'prn', 'com1', 'lpt9', 'Live', 'live.', 'live '])(
    'rejects unsafe ID %j',
    (id) => {
      expect(() => environmentId(id)).toThrow();
    }
  );
  it.each([
    'http://portal.example',
    'https://user:key@portal.example',
    'https://portal.example/path',
    'https://portal.example?token=x',
    'https://portal.example/#key'
  ])('rejects unsafe public URL %j', (url) => {
    expect(() => publicOrigin(url)).toThrow();
  });
});

describe('workspaces.json in portal releases', () => {
  let root: string;
  let generated: string;
  const template = new Map(
    ['package.json', 'shared/package.json', 'shared/src/index.ts', 'app/api/health/route.ts'].map(
      (name) => [name, Buffer.from(name)] as const
    )
  );
  const prepare = {
    kind: 'prepare' as const,
    formIds: [definition.id],
    template,
    approve: async () => ({
      'DEPLOY.md': '# Publishing\n',
      '.env.example': 'FMWEB_DATA_PASSWORD=\n'
    })
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'fmweb-releases-ws-'));
    generated = path.join(root, '.fmweb/generated');
    for (const [name, bytes] of [
      ...[...template].map(([key, value]) => ['runtime-next/' + key, value] as const),
      [formName, JSON.stringify(definition)],
      [layoutName, JSON.stringify(layout)]
    ] as const) {
      const file = path.join(generated, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
    }
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('ships an empty workspace manifest by default and copies a valid project manifest', async () => {
    const plain = await changePortalRelease(root, test, prepare);
    expect(
      JSON.parse(await readFile(path.join(plain.directory, 'workspaces.json'), 'utf8'))
    ).toEqual({
      version: 1,
      workspaces: []
    });

    const manifest = {
      version: 1,
      workspaces: [
        { id: 'dispatch', title: 'Dispatch', accounts: ['alice'], views: [definition.id] }
      ]
    };
    const source = path.join(root, '.fmweb/workspaces.json');
    await writeFile(source, `${JSON.stringify(manifest, null, 2)}\n`);
    const prepared = await changePortalRelease(root, test, prepare);
    expect(
      JSON.parse(await readFile(path.join(prepared.directory, 'workspaces.json'), 'utf8'))
    ).toEqual(manifest);
  });

  it('refuses a manifest naming a form outside the release or invalid restriction config', async () => {
    const source = path.join(root, '.fmweb/workspaces.json');
    await writeFile(
      source,
      JSON.stringify({
        version: 1,
        workspaces: [
          { id: 'dispatch', title: 'Dispatch', accounts: ['alice'], views: ['unselected-form'] }
        ]
      })
    );
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(/unselected-form/);

    await writeFile(source, '{"version":1,"workspaces":[],"restrictedViews":["orphan"]}');
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(/workspaces\.json/);
  });
});

describe('workspaces.json active-bundle integrity', () => {
  it('re-prepares an intact workspaces release and names workspaces.json when the active copy was edited', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'fmweb-ws-integrity-'));
    try {
      const generated = path.join(root, '.fmweb/generated');
      const template = new Map(
        [
          'package.json',
          'shared/package.json',
          'shared/src/index.ts',
          'app/api/health/route.ts'
        ].map((name) => [name, Buffer.from(name)] as const)
      );
      for (const [name, bytes] of [
        ...[...template].map(([key, value]) => ['runtime-next/' + key, value] as const),
        [formName, JSON.stringify(definition)],
        [layoutName, JSON.stringify(layout)]
      ] as const) {
        const file = path.join(generated, name);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, bytes);
      }
      const prepare = {
        kind: 'prepare' as const,
        formIds: [definition.id],
        template,
        approve: async () => ({
          'DEPLOY.md': '# Publishing\n',
          '.env.example': 'FMWEB_DATA_PASSWORD=\n'
        })
      };
      const environment = { id: 'default', profileId: 'default-profile', database: ' Events ' };
      const manifestJson = JSON.stringify({
        version: 1,
        workspaces: [
          { id: 'dispatch', title: 'Dispatch', accounts: ['alice'], views: [definition.id] }
        ]
      });
      await writeFile(path.join(root, '.fmweb/workspaces.json'), manifestJson);
      const first = await changePortalRelease(root, environment, prepare);
      // An intact bundle carrying workspaces.json passes the active-digest check on the next Prepare.
      await changePortalRelease(root, environment, prepare);

      // Editing workspaces.json inside .fmweb/deploy breaks the archived digest; the error must
      // name the edited file so the operator knows what to restore instead of hitting a dead end.
      await writeFile(
        path.join(first.directory, 'workspaces.json'),
        '{"version":1,"workspaces":[]}\n'
      );
      await expect(changePortalRelease(root, environment, prepare)).rejects.toThrow(
        /Invalid portal release data[\s\S]*workspaces\.json/
      );

      // Restore the archived bytes so the next intact Prepare succeeds before the removal case.
      await writeFile(path.join(first.directory, 'workspaces.json'), manifestJson);
      // Removing a file from the active bundle must also name it, never crash on undefined.equals.
      const second = await changePortalRelease(root, environment, prepare);
      await rm(path.join(second.directory, 'workspaces.json'));
      await expect(changePortalRelease(root, environment, prepare)).rejects.toThrow(
        /Invalid portal release data[\s\S]*workspaces\.json/
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('intake-embeddings.json in portal releases (#808)', () => {
  let root: string;
  let generated: string;
  const template = new Map(
    ['package.json', 'shared/package.json', 'shared/src/index.ts', 'app/api/health/route.ts'].map(
      (name) => [name, Buffer.from(name)] as const
    )
  );
  const prepare = {
    kind: 'prepare' as const,
    formIds: [definition.id],
    template,
    approve: async () => ({
      'DEPLOY.md': '# Publishing\n',
      '.env.example': 'FMWEB_DATA_PASSWORD=\n'
    })
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'fmweb-releases-embed-'));
    generated = path.join(root, '.fmweb/generated');
    for (const [name, bytes] of [
      ...[...template].map(([key, value]) => ['runtime-next/' + key, value] as const),
      [formName, JSON.stringify(definition)],
      [layoutName, JSON.stringify(layout)]
    ] as const) {
      const file = path.join(generated, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
    }
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('ships an empty embedding manifest by default and normalizes a valid project manifest', async () => {
    const plain = await changePortalRelease(root, test, prepare);
    expect(
      JSON.parse(await readFile(path.join(plain.directory, 'intake-embeddings.json'), 'utf8'))
    ).toEqual({
      version: 1,
      intakes: {}
    });

    const source = path.join(root, '.fmweb/intake-embeddings.json');
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(
      source,
      JSON.stringify({
        version: 1,
        intakes: { [definition.id]: { frameAncestors: ['https://Parent-A.example:443/'] } }
      })
    );
    const prepared = await changePortalRelease(root, test, prepare);
    expect(
      JSON.parse(await readFile(path.join(prepared.directory, 'intake-embeddings.json'), 'utf8'))
    ).toEqual({
      version: 1,
      intakes: { [definition.id]: { frameAncestors: ['https://parent-a.example'] } }
    });
  });

  it('refuses an embedding manifest naming an unselected form or an invalid origin', async () => {
    const source = path.join(root, '.fmweb/intake-embeddings.json');
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(
      source,
      JSON.stringify({
        version: 1,
        intakes: { 'unselected-form': { frameAncestors: ['https://parent-a.example'] } }
      })
    );
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(/unselected-form/);

    await writeFile(
      source,
      JSON.stringify({
        version: 1,
        intakes: { [definition.id]: { frameAncestors: ['https://*.example.com'] } }
      })
    );
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(
      /intake-embeddings\.json/
    );
  });

  it('refuses more than 50 embedded intakes so publishing matches the runtime cap', async () => {
    const source = path.join(root, '.fmweb/intake-embeddings.json');
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(
      source,
      JSON.stringify({
        version: 1,
        intakes: Object.fromEntries(
          Array.from({ length: 51 }, (_, i) => [
            `form-${i}`,
            { frameAncestors: ['https://parent-a.example'] }
          ])
        )
      })
    );
    await expect(changePortalRelease(root, test, prepare)).rejects.toThrow(
      /intake-embeddings\.json/
    );
  });
});
