import { Readable } from 'stream';
import type { IncomingMessage, ServerResponse } from 'http';
import { describe, expect, it, vi } from 'vitest';

import { FmBridgeServer } from '../../src/services/fmBridgeServer';
import { SavedQueriesStore } from '../../src/services/savedQueriesStore';
import type { ConnectionProfile } from '../../src/types/fm';
import { InMemoryMemento } from './mocks';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function createStore(): SavedQueriesStore {
  return new SavedQueriesStore(new InMemoryMemento() as never, new InMemoryMemento() as never, {
    getScope: () => 'workspace'
  });
}

describe('Saved queries store — paging values the Data API rejects', () => {
  it('drops a limit or offset below 1 when a query is created', () => {
    const store = createStore();

    const saved = store.createSavedQuery({
      name: 'Bad paging',
      profileId: 'profile-a',
      layout: 'Contacts',
      findJson: [{ Name: 'Ada' }],
      offset: 0,
      limit: -5
    });

    expect(saved.offset).toBeUndefined();
    expect(saved.limit).toBeUndefined();
  });

  it('drops a limit or offset below 1 when queries are imported', async () => {
    const store = createStore();

    const result = await store.importSavedQueries(
      JSON.stringify([
        {
          id: 'q-bad',
          name: 'Bad paging',
          profileId: 'profile-a',
          layout: 'Contacts',
          findJson: [{ Name: 'Ada' }],
          offset: 0,
          limit: -5
        }
      ])
    );

    expect(result).toMatchObject({ imported: 1 });
    const [saved] = await store.listSavedQueries();
    expect(saved?.offset).toBeUndefined();
    expect(saved?.limit).toBeUndefined();
  });

  it('keeps paging values the Data API accepts', async () => {
    const store = createStore();

    await store.importSavedQueries(
      JSON.stringify([
        {
          id: 'q-ok',
          name: 'Good paging',
          profileId: 'profile-a',
          layout: 'Contacts',
          findJson: [{ Name: 'Ada' }],
          offset: 5,
          limit: 10
        }
      ])
    );

    const [saved] = await store.listSavedQueries();
    expect(saved?.offset).toBe(5);
    expect(saved?.limit).toBe(10);
  });
});

describe('Saved queries store — paging values that were already stored', () => {
  it('repairs a stored query that holds paging values the Data API refuses', async () => {
    const globalState = new InMemoryMemento();
    const workspaceState = new InMemoryMemento();
    await workspaceState.update('filemaker.savedQueries.schemaVersion', 1);
    await workspaceState.update('filemaker.savedQueries.items', [
      {
        id: 'q-stored',
        name: 'Stored paging',
        profileId: 'profile-a',
        layout: 'Contacts',
        findJson: [{ Name: 'Ada' }],
        offset: 0,
        limit: -5,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ]);

    const store = new SavedQueriesStore(globalState as never, workspaceState as never, {
      getScope: () => 'workspace'
    });

    const [saved] = await store.listSavedQueries();
    // The query was stored before these rules and is run as it is: the paging values the
    // Data API refuses must not be sent.
    expect(saved?.offset).toBeUndefined();
    expect(saved?.limit).toBeUndefined();
  });

  it('reads a stored limit that was saved as a string', async () => {
    const store = createStore();

    await store.importSavedQueries(
      JSON.stringify([
        {
          id: 'q-string',
          name: 'String paging',
          profileId: 'profile-a',
          layout: 'Contacts',
          findJson: [{ Name: 'Ada' }],
          limit: '3'
        }
      ])
    );

    const [saved] = await store.listSavedQueries();
    // The string reached the server before as _limit=3; it must still do so.
    expect(saved?.limit).toBe(3);
  });
});

describe('FM bridge — /find paging values the Data API rejects', () => {
  it('answers 400 for an offset below 1 instead of sending _offset=0', async () => {
    const { server, client } = await createBridge();

    const response = await invokeBridge(server, '/fm/find', {
      layout: 'L',
      query: [{}],
      offset: -3
    });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: 'offset must be 1 or more.' });
    expect(client.listRecords).not.toHaveBeenCalled();
    expect(client.findRecords).not.toHaveBeenCalled();
  });

  it('answers 400 for a limit below 1 instead of sending _limit=0', async () => {
    const { server, client } = await createBridge();

    const response = await invokeBridge(server, '/fm/find', {
      layout: 'L',
      query: [{}],
      limit: 0
    });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: 'limit must be 1 or more.' });
    expect(client.listRecords).not.toHaveBeenCalled();
  });

  it('still forwards paging values the Data API accepts', async () => {
    const { server, client } = await createBridge();

    const response = await invokeBridge(server, '/fm/find', {
      layout: 'L',
      query: [{}],
      offset: 5,
      limit: 10
    });

    expect(response.status).toBe(200);
    expect(client.listRecords).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'profile-1' }),
      'L',
      { limit: 10, offset: 5, sort: undefined },
      expect.anything()
    );
  });
});

async function createBridge(): Promise<{
  server: FmBridgeServer;
  client: {
    listRecords: ReturnType<typeof vi.fn>;
    findRecords: ReturnType<typeof vi.fn>;
  };
}> {
  const bridgeProfile: ConnectionProfile = {
    id: 'profile-1',
    name: 'Local Profile',
    serverUrl: 'https://example.com',
    database: 'AppDB',
    authMode: 'direct',
    username: 'dev'
  };
  const client = {
    listRecords: vi.fn(async () => ({ data: [] })),
    findRecords: vi.fn(async () => ({ data: [] }))
  };
  const server = new FmBridgeServer(
    {
      getActiveProfileId: () => bridgeProfile.id,
      getProfile: vi.fn(async (id: string) => (id === bridgeProfile.id ? bridgeProfile : undefined))
    },
    client as never,
    {
      isWorkspaceTrusted: () => true,
      readProjectConfig: vi.fn(async () => ({
        schemaVersion: 1,
        name: 'Test Project',
        activeProfileId: bridgeProfile.id,
        environments: [],
        featureFlags: {
          runtimeGenerationEnabled: true,
          bridgeServerEnabled: true,
          commercialModeEnabled: false
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }))
    } as never,
    logger
  );
  (server as unknown as { sessionToken: string }).sessionToken = 'test-session-token';

  return { server, client: client as never };
}

async function invokeBridge(
  server: FmBridgeServer,
  route: string,
  payload: Record<string, unknown>
): Promise<{ status: number; body: string; json: unknown }> {
  const readable = new Readable({
    read() {}
  }) as IncomingMessage;
  readable.method = 'POST';
  readable.url = route;
  readable.headers = {
    'content-type': 'application/json',
    origin: 'http://localhost:3000',
    'x-fm-bridge-token': 'test-session-token'
  };
  (readable as IncomingMessage & { socket: { remoteAddress?: string } }).socket = {
    remoteAddress: '127.0.0.1'
  } as IncomingMessage['socket'];
  readable.push(JSON.stringify(payload));
  readable.push(null);

  let status = 200;
  let body = '';
  let headersSent = false;
  const headers: Record<string, string> = {};
  const response = {
    get statusCode() {
      return status;
    },
    set statusCode(value: number) {
      status = value;
    },
    get headersSent() {
      return headersSent;
    },
    setHeader(name: string, value: number | string | readonly string[]) {
      headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      return this as unknown as ServerResponse;
    },
    end(chunk?: string | Buffer) {
      headersSent = true;
      if (chunk) body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      return this as unknown as ServerResponse;
    }
  } as unknown as ServerResponse;

  const bridge = server as unknown as {
    handleRequest: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  };
  await bridge.handleRequest(readable, response);

  return { status, body, json: body ? (JSON.parse(body) as unknown) : {} };
}
