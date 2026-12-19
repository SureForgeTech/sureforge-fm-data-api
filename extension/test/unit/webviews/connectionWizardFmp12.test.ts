import { afterEach, describe, expect, it, vi } from 'vitest';
import nock from 'nock';

import { FMClient } from '../../../src/services/fmClient';
import { SecretStore } from '../../../src/services/secretStore';
import { handleTestConnection } from '../../../src/webviews/connectionWizard/testConnection';
import type { WizardContext } from '../../../src/webviews/connectionWizard/context';
import { InMemorySecretStorage } from '../mocks';

const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };

function harness() {
  const secrets = new SecretStore(new InMemorySecretStorage() as never);
  const client = new FMClient(secrets, logger);
  const posted: Array<Record<string, unknown>> = [];
  const ctx = {
    panel: {
      webview: {
        postMessage: async (message: Record<string, unknown>) => {
          posted.push(message);
        }
      }
    },
    secretStore: secrets,
    fmClient: client,
    logger,
    options: {},
    certState: { legacy: false },
    templateOrigins: new Set()
  } as unknown as WizardContext;
  return { ctx, posted };
}

afterEach(() => {
  nock.cleanAll();
});

describe('connection wizard .fmp12 and port 5003 handling', () => {
  it('tests a pasted .fmp12 database name against the hosted name without the suffix and says so', async () => {
    const { ctx, posted } = harness();
    const server = nock('https://fm.example.test')
      .get('/fmi/data/vLatest/productInfo')
      .reply(200, {
        response: { productInfo: { name: 'FileMaker Server', version: '21' } },
        messages: [{ code: '0', message: 'OK' }]
      })
      .get('/fmi/data/vLatest/databases')
      .reply(200, {
        response: { databases: [{ name: 'Sales' }] },
        messages: [{ code: '0', message: 'OK' }]
      })
      .post('/fmi/data/vLatest/databases/Sales/sessions')
      .reply(200, {
        response: { token: 'test-session-fixture' },
        messages: [{ code: '0', message: 'OK' }]
      })
      .delete('/fmi/data/vLatest/databases/Sales/sessions/test-session-fixture')
      .reply(200, { response: {}, messages: [{ code: '0', message: 'OK' }] });

    await handleTestConnection(ctx, {
      name: 'Test',
      authMode: 'direct',
      serverUrl: 'https://fm.example.test',
      database: 'Sales.fmp12',
      username: 'tester',
      password: 'typed fixture',
      apiBasePath: '/fmi/data',
      apiVersionPath: 'vLatest'
    });

    expect(server.isDone()).toBe(true);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'testSuccess',
        database: 'Sales',
        databaseNotice: expect.stringContaining('Removed .fmp12')
      })
    );
  });

  it('refuses port 5003 before opening any network connection', async () => {
    const { ctx, posted } = harness();
    const server = nock('https://fm.example.test:5003')
      .get('/fmi/data/vLatest/productInfo')
      .reply(200, {});

    await handleTestConnection(ctx, {
      name: 'Test',
      authMode: 'direct',
      serverUrl: 'fm.example.test:5003',
      database: 'Sales',
      username: 'tester',
      password: 'typed fixture',
      apiBasePath: '/fmi/data',
      apiVersionPath: 'vLatest'
    });

    expect(server.isDone()).toBe(false);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'testError',
        field: 'serverUrl',
        message: expect.stringContaining('Port 5003 is the FileMaker client port.')
      })
    );
  });
});
