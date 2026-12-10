import path from 'path';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import nock from 'nock';
import { expect, it, vi } from 'vitest';
import { intakeDefinitionSchema } from '@fmweb/shared';
import { FMClient } from '../../src/services/fmClient';
import { SecretStore } from '../../src/services/secretStore';
import { InMemorySecretStorage } from './mocks';
import { designerLayoutMetadata, designerPortalMetadata } from '../../src/fmweb/fieldMetadata';
import { registrationAppFromFields, editableRelatedGroups } from '../../src/services/fmWebAppModel';
import { FmWebRegistrationService } from '../../src/services/fmWebRegistrationService';
import { FmWebStaffService } from '../../src/services/fmWebStaffService';
import type { ConnectionProfile } from '../../src/types/fm';

interface Engine {
  dispatch(input: {
    method: string;
    pathname: string;
    query: URLSearchParams;
    headers: Record<string, string>;
    body: Buffer;
  }): Promise<{ status: number; headers: Record<string, string>; json: Record<string, unknown> }>;
}

it('builds a portal form, validates choices, creates its related rows and reads them as staff through the real mock engine', async () => {
  const modulePath = path.resolve(__dirname, '../mock-server/lib/engine.mjs');
  const module = (await import(modulePath)) as { createEngine(): Engine };
  const engine = module.createEngine();
  const profile: ConnectionProfile = {
    id: 'related',
    name: 'Related',
    authMode: 'direct',
    serverUrl: 'http://127.0.0.1:18081',
    username: 'tester',
    database: 'Quality'
  };
  const root = await mkdtemp(path.join(tmpdir(), 'fmweb-related-engine-'));
  const server = nock(profile.serverUrl).persist();
  let creates = 0;
  for (const method of ['GET', 'POST'])
    server.intercept(/.*/, method).reply(async function (uri, body) {
      const url = new URL(uri, profile.serverUrl);
      if (this.req.method === 'POST' && url.pathname.endsWith('/records')) creates++;
      const headers = Object.fromEntries(
        Object.entries(this.req.headers).map(([key, value]) => [key, String(value)])
      );
      const reply = await engine.dispatch({
        method: this.req.method,
        pathname: url.pathname,
        query: url.searchParams,
        headers,
        body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? {}))
      });
      return [reply.status, reply.json, reply.headers];
    });
  try {
    const secrets = new SecretStore(new InMemorySecretStorage() as never);
    await secrets.setPassword(profile.id, 'testpass1');
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
    const client = new FMClient(secrets, logger, 3000);
    const metadata = await client.getLayoutMetadata(profile, 'Customers');
    const fields = designerLayoutMetadata('Customers', metadata).fields.filter((field) =>
      ['FirstName', 'LastName'].includes(field.name)
    );
    const app = registrationAppFromFields('Customers', fields, {
      portals: designerPortalMetadata(metadata)
    });
    const group = editableRelatedGroups(app.definition, app.layout).find(
      (item) => item.portal === 'Orders'
    )!;
    const status = group.fields.find((field) => field.fmFieldName === 'Orders::Status')!;
    const note = group.fields.find((field) => field.fmFieldName === 'Orders::Notes')!;
    expect(status.kind).toBe('select');
    expect(status.options?.length).toBeGreaterThan(0);
    expect(status.options).not.toContain('-');
    app.definition = intakeDefinitionSchema.parse({
      ...app.definition,
      related: [{ ...group, fields: [status, note] }]
    });
    const values = Object.fromEntries(
      app.definition.fields.map((field) => [field.id, 'Synthetic Related Test'])
    );
    const row = { [status.id]: status.options![0], [note.id]: 'Synthetic portal row' };
    const request = {
      intakeId: app.definition.id,
      submissionId: randomUUID(),
      values: { ...values, [group.id]: [row] }
    };
    const service = new FmWebRegistrationService({
      ...app,
      profile,
      ledgerRoot: path.join(root, 'receipts'),
      assertAllowed: async () => {},
      createRecord: client.createRecord.bind(client)
    });
    expect(
      await service.submit({
        ...request,
        values: { ...values, [group.id]: [{ ...row, [status.id]: 'NotAType' }] }
      })
    ).toMatchObject({ status: 'invalid' });
    expect(creates).toBe(0);
    const result = await service.submit(request);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(creates).toBe(1);
    const recordId = String(result.receipt).slice(3);
    const record = await client.getRecord(profile, 'Customers', recordId);
    expect(record.portalData?.Orders).toEqual([
      expect.objectContaining({
        'Orders::Notes': 'Synthetic portal row',
        'Orders::Status': status.options![0]
      })
    ]);
    const staff = new FmWebStaffService({
      ...app,
      profile,
      assertAllowed: async () => {},
      assertEditAllowed: async () => {},
      getRecord: client.getRecord.bind(client),
      listRecords: client.listRecords.bind(client),
      editRecord: client.editRecord.bind(client)
    });
    const read = await staff.handle({ route: 'staffGetRecord', payload: { recordId } });
    expect(read).toMatchObject({
      status: 'ok',
      record: {
        related: {
          [group.id]: [
            {
              recordId: expect.stringMatching(/^\d+$/),
              values: { [note.id]: 'Synthetic portal row', [status.id]: status.options![0] }
            }
          ]
        }
      }
    });
  } finally {
    nock.cleanAll();
    await rm(root, { recursive: true, force: true });
  }
});
