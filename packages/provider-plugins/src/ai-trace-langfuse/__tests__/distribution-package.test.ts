/** Shared distribution publication contract: inspect the tarball built from the real selected source. */
import { parseNpmPackJson } from '../../../../../scripts/lib/npm-pack-json.js';
import { afterEach, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { copyFile, cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computePluginIntegrity } from '@jini-ai/plugins/host/node';
import { buildProviderPlugin } from '../../../../../scripts/testing/provider-plugin.js';

const id = 'ai-trace-langfuse';
const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
const sourceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('exports its provider subpaths from the shared distribution with build-only vendor dependencies', async () => {
  const pkg = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  expect(pkg.name).toBe('@jini-ai/provider-plugins');
  expect(pkg.exports[`./${id}`]).toBe(`./plugins/${id}/${pkg.version}/jini.plugin.json`);
  expect(pkg.exports[`./${id}/*`]).toBe(`./plugins/${id}/*`);
  expect(pkg.files).toContain(`plugins/${id}`);
  expect(pkg.scripts.build).toContain(`node --import tsx scripts/build.ts ${id} .`);
  expect(pkg.scripts.prepack).toBe('pnpm run build');
  expect(pkg.devDependencies['@jini-ai/plugins']).toBe('workspace:^');
  for (const field of ['dependencies', 'optionalDependencies']) expect(pkg[field] ?? {}).toEqual({});
  // The shared distribution's tsc-emitted host subpaths (dist/xai/routes.js, dist/model-proxy-*) import core and protocol at
  // runtime, so the package declares exactly those two as host-supplied peers (8cff6fb196, 73ab131069); the sealed payload
  // itself still resolves neither (see artifact.integration.test.ts HOST_SUPPLIED_PEERS).
  // Packages version independently, so each peer range follows that peer's own release, not this distribution's.
  const peerVersion = (name: string): string => (JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../${name}/package.json`, import.meta.url)), 'utf8')) as { version: string }).version;
  expect(pkg.peerDependencies).toEqual({ '@jini-ai/core': `^${peerVersion('core')}`, '@jini-ai/protocol': `^${peerVersion('protocol')}` });
  expect(pkg.bundledDependencies ?? []).toEqual([]);
  expect(pkg.bundleDependencies ?? []).toEqual([]);
});

it('packs exactly the selected versioned payload with verified integrity and retained attribution', async () => {
  const root = await mkdtemp(path.join(tmpdir(), `${id}-pack-`)); roots.push(root);
  const pkg = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  const entry = await buildProviderPlugin({ packageRoot: sourceRoot, id, destinationPackageRoot: packageRoot }, { outputRoot: root });
  expect(entry).toEqual({ id, version: pkg.version, path: `plugins/${id}/${pkg.version}` });
  expect(await readdir(path.join(root, 'plugins'))).toEqual([id]);
  for (const name of ['package.json', 'README.md', 'LICENSE', 'NOTICE']) await copyFile(path.join(packageRoot, name), path.join(root, name));
  // Include the real tests in staging so the publication allowlist must actively exclude them.
  await cp(path.join(sourceRoot, 'src', id, '__tests__'), path.join(root, '__tests__'), { recursive: true });
  const packed = await exec('npm', ['pack', '--ignore-scripts', '--json', '--cache', path.join(root, 'npm-cache')], { cwd: root });
  const tarball = parseNpmPackJson({ stdout: packed.stdout });
  const archive = path.join(root, tarball.filename);
  const listing = await exec('tar', ['-tzf', archive]);
  await exec('tar', ['-xzf', archive, '-C', root]);
  const artifact = path.join(root, 'package', entry.path);
  const manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8'));
  const source = JSON.parse(await readFile(path.join(sourceRoot, 'src', id, 'jini.plugin.json'), 'utf8'));
  expect(manifest).toEqual({ ...source, version: pkg.version, integrity: expect.any(Object) });
  expect(manifest.contributes?.tools ?? []).toEqual([]);
  expect(manifest.capabilities).not.toContain('tools.register');
  expect(manifest.integrity['server/index.mjs']).toMatch(/^sha256-[a-f0-9]{64}$/);
  expect(await computePluginIntegrity({ sourceDir: artifact })).toEqual(manifest.integrity);
  const expected = ['package.json', 'README.md', 'LICENSE', 'NOTICE', `${entry.path}/jini.plugin.json`,
    ...Object.keys(manifest.integrity).map(name => `${entry.path}/${name}`)];
  expect(listing.stdout.trim().split('\n').sort()).toEqual(expected.map(name => `package/${name}`).sort());
  const owner = pkg.name.replace(/[^a-z0-9._-]/gi, '_');
  for (const name of ['LICENSE', 'NOTICE']) {
    const reviewed = await readFile(path.join(packageRoot, name), 'utf8');
    expect(await readFile(path.join(root, 'package', name), 'utf8')).toBe(reviewed);
    expect(await readFile(path.join(artifact, 'licenses', owner, name), 'utf8')).toBe(reviewed);
  }
  const supplement = await readFile(path.join(sourceRoot, 'license-supplements/github.com_langfuse_langfuse-js/LICENSE'), 'utf8');
  for (const name of ['langfuse', 'langfuse-core']) {
    expect(await readFile(path.join(artifact, 'licenses', name, 'LICENSE'), 'utf8')).toBe(supplement);
  }
  expect(await readFile(path.join(artifact, 'NOTICE'), 'utf8')).toBe(await readFile(path.join(sourceRoot, 'src', id, 'NOTICE'), 'utf8'));
}, 120_000);
