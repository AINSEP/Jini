import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createLinuxTier2CallRunner } from '../linux-process.js';
import type { Tier2Request } from '../protocol.js';

const transport = vi.hoisted(() => ({ input: vi.fn(), next: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: vi.fn((_file, _args, _options, callback) => {
  transport.next(callback);
  return { stdin: { on: vi.fn(), end: transport.input } };
}) }));

const here = fileURLToPath(import.meta.url);
const root = dirname(here);
const runtime = dirname(root);
const request: Tier2Request = {
  kind: 'probe',
  plugin: { pluginId: 'sample', entryPath: here, packageRoot: root, capabilities: [], hooks: [] },
};

function runner(messageBytes?: number) {
  return createLinuxTier2CallRunner({
    bubblewrap: process.execPath, runtimeRoot: runtime, workerEntry: 'process-entry.ts',
    ...(messageBytes === undefined ? {} : { messageBytes }),
  });
}

describe.skipIf(process.platform !== 'linux')('Linux process transport', () => {
  it('mounts the two code directories read-only, isolates the network, and rewrites request paths', async () => {
    transport.next.mockImplementation(callback => callback(null, '{"ok":true,"kind":"probe","hooks":[]}'));
    await expect(runner()(request)).resolves.toEqual({ ok: true, kind: 'probe', hooks: [] });
    expect(execFile).toHaveBeenLastCalledWith(
      realpathSync(process.execPath),
      [
        '--unshare-all', '--unshare-user', '--disable-userns', '--new-session', '--die-with-parent', '--clearenv', '--cap-drop', 'ALL',
        '--ro-bind', realpathSync(runtime), '/runtime', '--ro-bind', realpathSync(process.execPath), '/node',
        '--ro-bind', realpathSync(root), '/plugin', '--remount-ro', '/', '--chdir', '/runtime', '--',
        '/node', '--permission', '--allow-fs-read=/runtime', '--allow-fs-read=/plugin', '--max-old-space-size=128',
        '/runtime/process-entry.ts',
      ],
      { cwd: '/', env: {}, timeout: 3000, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL' },
      expect.any(Function),
    );
    expect(JSON.parse(transport.input.mock.lastCall![0])).toEqual({
      ...request,
      plugin: { ...request.plugin, entryPath: '/plugin/' + basename(here), packageRoot: '/plugin' },
    });
  });

  it('rejects a package without a registered root, a non-contained entry, and an oversized request before launch', async () => {
    vi.mocked(execFile).mockClear();
    const { packageRoot: _packageRoot, ...plugin } = request.plugin;
    await expect(runner()({ ...request, plugin })).rejects.toThrow('registered package directory');
    await expect(runner()({ ...request, plugin: { ...request.plugin, entryPath: join(runtime, 'process-entry.ts') } }))
      .rejects.toThrow('inside its mounted directory');
    await expect(runner(16)(request)).rejects.toThrow('message limit');
    expect(execFile).not.toHaveBeenCalled();
  });

  it('fails closed on a launcher error or an invalid reply', async () => {
    transport.next.mockImplementationOnce(callback => callback(new Error(here), ''));
    await expect(runner()(request)).rejects.toThrow(/^Tier-2 sandbox process failed or exceeded its resource limits\.$/u);
    transport.next.mockImplementationOnce(callback => callback(null, '{"ok":true,"kind":"beforeSave","patch":{}}'));
    await expect(runner()(request)).rejects.toThrow('Invalid Tier-2 sandbox reply.');
  });
});
