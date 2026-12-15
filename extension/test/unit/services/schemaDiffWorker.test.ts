import { afterEach, describe, expect, it, vi } from 'vitest';

type MessageListener = (message: unknown) => void;

const request = {
  profileId: 'p1',
  layout: 'Contacts',
  beforeFields: [],
  afterFields: []
};

function makePort() {
  let captured: MessageListener | undefined;
  const port = {
    once: vi.fn((event: string, listener: MessageListener) => {
      // Only the 'message' listener is the request handler: registering any other event would
      // leave the worker deaf to its parent, and this fake must notice that.
      if (event === 'message') {
        captured = listener;
      }
      return port;
    }),
    postMessage: vi.fn(),
    close: vi.fn()
  };
  return {
    port,
    deliver: (message: unknown) => {
      if (!captured) throw new Error('the worker never registered a message listener');
      captured(message);
    }
  };
}

async function loadWorker(parentPort: unknown, diffSchemaFields: unknown): Promise<void> {
  vi.resetModules();
  vi.doMock('node:worker_threads', () => ({ parentPort }));
  vi.doMock('../../../src/services/schemaDiff', () => ({ diffSchemaFields }));
  await import('../../../src/services/schemaDiffWorker');
}

afterEach(() => {
  vi.doUnmock('node:worker_threads');
  vi.doUnmock('../../../src/services/schemaDiff');
  vi.resetModules();
});

describe('schema diff worker', () => {
  it('answers a request with the diff and closes the port', async () => {
    const { port, deliver } = makePort();
    const diff = { added: [], removed: [], unchanged: [] };
    const diffSchemaFields = vi.fn().mockReturnValue(diff);
    await loadWorker(port, diffSchemaFields);

    deliver(request);

    expect(port.once).toHaveBeenCalledWith('message', expect.any(Function));
    expect(diffSchemaFields).toHaveBeenCalledWith(request);
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'success', diff });
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('reports a thrown error with its stack instead of crashing', async () => {
    const { port, deliver } = makePort();
    const failure = new Error('diff blew up');
    const diffSchemaFields = vi.fn(() => {
      throw failure;
    });
    await loadWorker(port, diffSchemaFields);

    deliver(request);

    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'error',
      message: 'diff blew up',
      stack: failure.stack
    });
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('reports a thrown non-error as a string with no stack', async () => {
    const { port, deliver } = makePort();
    const diffSchemaFields = vi.fn(() => {
      throw 'plain string';
    });
    await loadWorker(port, diffSchemaFields);

    deliver(request);

    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'error',
      message: 'plain string',
      stack: undefined
    });
  });

  it('still closes the port when posting the answer fails', async () => {
    const { port, deliver } = makePort();
    port.postMessage.mockImplementation(() => {
      throw new Error('port already closed');
    });
    await loadWorker(port, vi.fn().mockReturnValue({ added: [], removed: [], unchanged: [] }));

    expect(() => deliver(request)).toThrow('port already closed');
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('refuses to run outside a worker thread', async () => {
    await expect(loadWorker(null, vi.fn())).rejects.toThrow(
      'Schema diff worker must run inside a worker thread.'
    );
  });
});
