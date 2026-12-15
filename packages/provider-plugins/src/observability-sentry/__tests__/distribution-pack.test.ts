import { parseNpmPackJson } from '../../../../../scripts/lib/npm-pack-json.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { computePluginIntegrity } from '@jini-ai/plugins/host/node';
import type { PluginManifest } from '@jini-ai/plugins/host';
import { buildProviderPlugin } from '../../../../../scripts/testing/provider-plugin.js';
import { assertPluginPackageIsolation } from '../../../../../scripts/check-plugin-isolation.js';
import { withHost } from "../../__tests__/observability-host.js";

const exec = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
const sourceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const id = 'observability-sentry';
const packageName = '@jini-ai/provider-plugins';
const documents = ['package.json', 'README.md', 'LICENSE', 'NOTICE'];
let root: string;
let installed: string;
let artifact: string;
let artifactPath: string;
let packedFiles: string[];
let manifest: PluginManifest;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'observability-sentry-pack-'));
  const distribution = path.join(root, 'distribution');
  await mkdir(distribution);
  for (const name of documents) await copyFile(path.join(packageRoot, name), path.join(distribution, name));
  const entry = await buildProviderPlugin({ packageRoot: sourceRoot, id, destinationPackageRoot: distribution });
  artifactPath = entry.path;
  // Build in scratch first; lifecycle suppression keeps pack inspection from rewriting the checkout.
  const packed = await exec('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--cache', path.join(root, 'npm-cache')], { cwd: distribution });
  const result = parseNpmPackJson({ stdout: packed.stdout });
  const tarball = path.join(distribution, result.filename);
  const inventory = await exec('tar', ['-tzf', tarball]);
  packedFiles = inventory.stdout.trim().split('\n').filter(name => !name.endsWith('/')).map(name => name.replace(/^package\//, '')).sort();
  installed = path.join(root, 'node_modules', packageName);
  await mkdir(installed, { recursive: true });
  await exec('tar', ['-xzf', tarball, '-C', installed, '--strip-components=1']);
  artifact = path.join(installed, artifactPath);
  manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8')) as PluginManifest;
}, 120_000);
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

it('packs exactly its own sealed artifact and provenance without sibling code or runtime dependencies', async () => {
  const pkg = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'));
  expect(pkg.name).toBe(packageName);
  expect(artifactPath).toBe(`plugins/${id}/${pkg.version}`);
  expect(packedFiles).toEqual([...documents, `${artifactPath}/jini.plugin.json`,
    ...Object.keys(manifest.integrity).map(file => `${artifactPath}/${file}`)].sort());
  assertPluginPackageIsolation({ manifest: pkg, packedPaths: packedFiles, pluginIds: [id] });
  expect(packedFiles.filter(file => /(?:^|\/)(?:src|tests|__tests__|node_modules|coverage|\.cache)(?:\/|$)|\.(?:map|ts|tsx|tsbuildinfo)$/.test(file))).toEqual([]);
  for (const field of ['dependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies']) expect(pkg[field]).toBeUndefined();
  // The shared distribution's tsc-emitted host subpaths (dist/xai/routes.js, dist/model-proxy-*) import core and protocol at
  // runtime, so the package declares exactly those two as host-supplied peers (8cff6fb196, 73ab131069); the sealed payload
  // itself still resolves neither (see artifact.integration.test.ts HOST_SUPPLIED_PEERS).
  // Packages version independently, so each peer range follows that peer's own release, not this distribution's.
  const peerVersion = (name: string): string => (JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../${name}/package.json`, import.meta.url)), 'utf8')) as { version: string }).version;
  expect(pkg.peerDependencies).toEqual({ '@jini-ai/core': `^${peerVersion('core')}`, '@jini-ai/protocol': `^${peerVersion('protocol')}` });
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) expect(pkg.scripts[hook]).toBeUndefined();
  expect(pkg.scripts.build).toContain(`node --import tsx scripts/build.ts ${id} .`);
  expect(pkg.scripts.prepack).toBe('pnpm run build');
});

it('preserves the source contract and retains only this distribution attribution under verified integrity', async () => {
  const source = JSON.parse(await readFile(path.join(sourceRoot, 'src', id, 'jini.plugin.json'), 'utf8'));
  const pkg = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'));
  expect(manifest).toEqual({ ...source, version: pkg.version, integrity: manifest.integrity });
  expect(manifest.integrity).toEqual(await computePluginIntegrity({ sourceDir: artifact }));
  expect(manifest.integrity['server/index.mjs']).toMatch(/^sha256-[a-f0-9]{64}$/);
  const owner = `licenses/${packageName.replace(/[^a-z0-9._-]/gi, '_')}`;
  for (const name of ['LICENSE', 'NOTICE']) {
    expect(await readFile(path.join(artifact, owner, name), 'utf8')).toBe(await readFile(path.join(packageRoot, name), 'utf8'));
  }
  expect(await readFile(path.join(artifact, 'NOTICE'), 'utf8')).toBe(await readFile(path.join(sourceRoot, 'src', id, 'NOTICE'), 'utf8'));
});

it('resolves the package manifest and artifact export outside the workspace with no sibling plugin installed', async () => {
  const resolve = createRequire(path.join(root, 'host.cjs')).resolve;
  // Node resolves symlinks; macOS's /var scratch path aliases /private/var.
  expect(await realpath(resolve(`${packageName}/package.json`))).toBe(await realpath(path.join(installed, 'package.json')));
  expect(await realpath(resolve(`${packageName}/${artifactPath}/server/index.mjs`))).toBe(await realpath(path.join(artifact, 'server/index.mjs')));
  expect(await readdir(path.join(root, 'node_modules/@jini-ai'))).toEqual(['provider-plugins']);
});


it.each([undefined, false, true])('the installed sealed artifact enforces exportEnabled=%s for errors, spans and native uploads', async exportEnabled => {
  const { createSentryProvider } = await import(pathToFileURL(path.join(artifact, 'server/index.mjs')).href);
  const envelopes: unknown[] = [];
  const resource = createSentryProvider({ dsn: 'https://public@sentry.invalid/1', tracesSampleRate: 1, environment: 'production' }, withHost({
    exportEnabled,
    transport: () => ({ send: async (envelope: unknown) => { envelopes.push(envelope); return { statusCode: 200 }; }, flush: async () => true }),
  }));
  try {
    expect(resource.port.reportError({ error: Object.assign(new Error('browser failure'), { name: 'AdminBrowserError' }),
      context: { operation: 'admin.browser.error' } })).toBeUndefined();
    resource.port.trackOperation({ name: 'telemetry.test' }).end({ outcome: 'completed', failed: false });
    expect(Boolean(resource.port.crashUpload)).toBe(exportEnabled === true);
  } finally { await resource.dispose({}); }
  expect(envelopes.length > 0).toBe(exportEnabled === true);
});
