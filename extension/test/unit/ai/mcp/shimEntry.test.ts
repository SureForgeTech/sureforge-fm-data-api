import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `shim.ts` is the entry point MCP clients spawn as its own process, so its line only ever
 * runs out of process and the end-to-end test that builds and spawns it never attributes
 * coverage to it. Importing it here runs the real entry against this process: with no
 * discovery folder it must print the usage diagnostic to stderr and exit 1, and nothing
 * else may happen.
 */
describe('stdio shim entry point', () => {
  const originalArgv = process.argv;
  const originalDir = process.env.FM_AI_DIR;

  afterEach(() => {
    process.argv = originalArgv;
    if (originalDir === undefined) delete process.env.FM_AI_DIR;
    else process.env.FM_AI_DIR = originalDir;
    vi.restoreAllMocks();
  });

  it('reports the missing discovery folder on stderr and exits 1', async () => {
    process.argv = ['node', 'aiMcpShim.js'];
    delete process.env.FM_AI_DIR;
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    await import('../../../../src/ai/mcp/shim');

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('missing --dir'));
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Copy MCP Config'));
    // stdout is the protocol channel: the diagnostic must never land there.
    expect(stdout).not.toHaveBeenCalled();
  });
});
