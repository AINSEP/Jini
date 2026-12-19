import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { buildProviderPlugin } from '../../scripts/build.js';
import { writeReleaseMetadata } from '../../scripts/release-metadata.js';

const exec = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const id = 'observability-sqlite-trace';

// This ESM consumer is written once and run in a fresh Node process after each build.
const host = `
  import assert from 'node:assert/strict';
  import { readFile } from 'node:fs/promises';
  import { createRequire } from 'node:module';
  import { pathToFileURL } from 'node:url';

  const manifest = import.meta.resolve('@jini-ai/provider-plugins/observability-sqlite-trace');
  const entry = import.meta.resolve('@jini-ai/provider-plugins/observability-sqlite-trace/server');
  assert.equal(entry, new URL('server/index.mjs', manifest).href);
  const require = createRequire(import.meta.url);
  assert.equal(pathToFileURL(require.resolve('@jini-ai/provider-plugins/observability-sqlite-trace/server')).href, entry);
  const { default: plugin } = await import('@jini-ai/provider-plugins/observability-sqlite-trace/server');
  const contracts = [];
  plugin.definition.setup({ providers: { register: ({ contract }) => contracts.push(contract) } });
  assert.deepEqual(contracts, ['ai_trace', 'observability']);
  const { version } = JSON.parse(await readFile(new URL(manifest), 'utf8'));
  process.stdout.write(JSON.stringify({ version, entry }));
`;

it('resolves the manifest-sealed SQLite trace module across a version bump with the same host', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'jini-sqlite-trace-server-'));
  try {
    const destinationPackageRoot = path.join(root, 'node_modules/@jini-ai/provider-plugins');
    await mkdir(destinationPackageRoot, { recursive: true });
    const hostPath = path.join(root, 'host.mjs');
    await writeFile(hostPath, host);
    const source = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8')) as {
      name: string; version: string; exports: Record<string, unknown>;
    };
    const manifestPath = path.join(destinationPackageRoot, 'package.json');
    const manifestAlias = `./${id}`;
    const serverAlias = `./${id}/server`;
    await writeFile(manifestPath, JSON.stringify({
      ...source, files: [`plugins/${id}`],
      exports: { [manifestAlias]: source.exports[manifestAlias], [serverAlias]: source.exports[serverAlias] },
    }));
    const runHost = async () => JSON.parse((await exec(process.execPath, [hostPath])).stdout) as {
      version: string; entry: string;
    };

    await buildProviderPlugin({ packageRoot, destinationPackageRoot, id });
    const first = await runHost();
    const [major, minor, patch] = source.version.split('.');
    const bumped = `${major}.${minor}.${Number(patch) + 1}`;
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as object;
    await writeFile(manifestPath, JSON.stringify({ ...manifest, version: bumped }));
    await buildProviderPlugin({ packageRoot, destinationPackageRoot, id });
    await writeReleaseMetadata({ root: destinationPackageRoot });
    const second = await runHost();
    expect(first.version).toBe(source.version);
    expect(second.version).toBe(bumped);
    expect(second.entry).not.toBe(first.entry);
    expect(second.entry).toContain(`/${bumped}/server/index.mjs`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
