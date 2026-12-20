import { parseNpmPackJson } from '../../../../scripts/lib/npm-pack-json.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { observabilityProviderContract } from '@jini-ai/diagnostics/observability';
import { paymentsProviderContract, type PaymentProvider, type ProviderContext } from '@jini-ai/commerce/payments/kernel';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readdir, readFile, rm, copyFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import {
  createPluginContributionRegistry, createPluginProviderHost, validateBrowserProviders, type ManifestHostPorts, type PluginSdkBinding,
  type PluginManifest, type PluginTierPolicy,
} from '@jini-ai/plugins/host';
import { build } from 'esbuild';
import { buildProviderPlugin } from '../../scripts/build.js';
import { assertPluginPackageIsolation } from '../../../../scripts/check-plugin-isolation.js';
import { ADAPTER_FILE, POSTHOG_BROWSER_VERSION, POSTHOG_SDK_INTEGRITY, SDK_FILE } from '../analytics-posthog/consent.js';
import type { createPostHogProvider } from '../analytics-posthog/index.js';
import { openTestTraceDatabase } from '../observability-sqlite-trace/__tests__/trace-database.js';
import { migrate } from '../observability-sqlite-trace/schema.js';
import { admitBrowserProviderAssets, previewSitePluginInstall, installSitePlugin, loadPlugin, snapshotPluginModuleGraph } from '@jini-ai/plugins/host/node';
import { describeTelemetryFailure, hostScope } from './observability-host.js';
import { openBuiltChart } from './browser-provider-dom.js';

const exec = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const binding: PluginSdkBinding = {
  hookIds: [], hookSemantics: {}, beforeSaveHook: 'unused', runtimeSdkVersion: '0.1.0',
  buildSdk: ({ sdk }) => sdk, definePlugin: definition => ({ definition }),
  readDefinedPlugin: ({ moduleValue }) => {
    const plugin = (moduleValue as { default?: ReturnType<PluginSdkBinding['definePlugin']> }).default;
    return plugin && typeof plugin.definition?.setup === 'function' ? plugin : null;
  },
};
const host: ManifestHostPorts = {
  identityNamespace: 'jini', pluginSdkBinding: binding, capabilityVocabulary: ['providers.register'], coreOwnerName: 'host',
  declarativeContentTypes: {
    validateManifest: () => ({ errors: [] }), parse: () => ({ decls: [], errors: [] }),
    plan: async () => ({ conflicts: [], items: [] }), apply: async () => {},
  },
};
const tierPolicy: PluginTierPolicy = { execution: 'in-process', siteErrors: () => [], checkInstall: () => {}, allowLoad: ({ manifest }) => manifest.tier === 'tier-3' };

/** A server provider: the domain validator a host injects, and configuration whose initialization opens no connection. */
type ServerSpec = { contract: string; id: string; validate: (port: unknown) => boolean; input: (namespace: string) => Record<string, unknown>; probe?: (port: unknown) => unknown;
  /** The helpers the domain's contract registration hands the factory as `optional.context`; the real host passes them through `initialize`. */
  context?: Readonly<Record<string, unknown>>;
  /** Source text of the factory's optional argument in the standalone Node process, which cannot import a domain package. */
  standaloneOptions?: string;
  /** Every provider the manifest contributes, when it is more than the one this spec loads. */
  providers?: readonly { contract: string; id: string; contractVersion: number }[];
  /** What the real host adds to `host.initialize`'s `factoryOptions` for this contract (the span scope, the telemetry classifier). */
  factoryOptions?: Readonly<Record<string, unknown>> };
/** A browser-only provider: its exact `browserProviders` declaration (contract version 1; `kind`
 * defaults to `chart`). */
type BrowserSpec = { browser: { kind?: 'chart' | 'diagram'; id: string; kinds: readonly string[]; javascript: string; stylesheet?: string } };
const isBrowserSpec = (spec: ServerSpec | BrowserSpec): spec is BrowserSpec => 'browser' in spec;
/** The standalone Node process cannot import diagnostics, so it gets inert stand-ins with the same shapes the host binds. */
const STANDALONE_OBSERVABILITY_OPTIONS = `{ scope: { active: () => undefined, run: ({ fn }) => fn() }, describeTelemetryFailure: () => ({}), context: {
  redactOperationAttributes: ({ attributes }) => ({ ...attributes }), errorType: () => 'Error', redactLabel: ({ text }) => text,
  describeReportedError: () => ({ type: 'Error', message: '' }), describeTelemetryFailure: () => ({}),
  resolveObservabilityConfig: (required, optional = {}) => ({ enabled: true, serviceName: required.serviceName, tracerName: required.tracerName, endpoint: optional.endpoint + '/v1/traces' }) } }`;
/** Per plugin source, one server or browser spec. */
const SPECS: Record<string, ServerSpec | BrowserSpec> = {
  'ai-trace-langfuse': { contract: 'ai_trace', id: 'langfuse', validate: port => typeof (port as { record?: unknown })?.record === 'function',
    input: () => ({ publicKey: 'pk-lf-unused', secretKey: 'sk-lf-unused', baseUrl: 'http://langfuse.invalid' }) },
  'analytics-posthog': { contract: 'product_analytics', id: 'posthog', validate: port => typeof (port as { capture?: unknown })?.capture === 'function',
    input: () => ({ apiKey: 'phc_unused', host: 'https://posthog.invalid' }),
    factoryOptions: { describeTelemetryFailure }, standaloneOptions: '{ describeTelemetryFailure: () => ({}) }' },
  'formspree': { contract: 'form_collection', id: 'formspree', validate: port => typeof (port as { plan?: unknown })?.plan === 'function', input: () => ({}) },
  'google-forms': { contract: 'form_collection', id: 'google_forms', validate: port => typeof (port as { plan?: unknown })?.plan === 'function', input: () => ({}) },
  // xAI ships two contributions: its routes and the one Grok `media` factory (the former `xai-grok-imagine` artifact folded in; see xai/__tests__/media-plugin.test.ts).
  'xai': { contract: 'xai_routes', id: 'xai', validate: port => typeof (port as { routes?: unknown })?.routes === 'function', input: () => ({}),
    providers: [{ contract: 'xai_routes', id: 'xai', contractVersion: 1 }, { contract: 'media', id: 'grok', contractVersion: 1 }] },
  'payments-stripe': { contract: 'payments', id: 'stripe', validate: port => paymentsProviderContract.validate({ provider: port }) === undefined,
    input: () => ({}), context: paymentsProviderContract.context,
    standaloneOptions: '{ context: { paymentError: required => required, moneyProblem: () => null } }' },
  'observability-opentelemetry': { contract: 'observability', id: 'opentelemetry', validate: port => observabilityProviderContract.validate({ provider: port }) === undefined,
    input: () => ({ serviceName: 'artifact-test', tracerName: 'artifact', endpoint: 'http://127.0.0.1:9', headers: { authorization: 'Bearer unused' } }),
    context: observabilityProviderContract.context, standaloneOptions: STANDALONE_OBSERVABILITY_OPTIONS, factoryOptions: { scope: hostScope() } },
  'observability-sentry': { contract: 'observability', id: 'sentry', validate: port => observabilityProviderContract.validate({ provider: port }) === undefined,
    input: () => ({ dsn: 'https://public@sentry.invalid/1' }), context: observabilityProviderContract.context, standaloneOptions: STANDALONE_OBSERVABILITY_OPTIONS, factoryOptions: { scope: hostScope() } },
  'observability-sqlite-trace': { contract: 'observability', id: 'sqlite_trace', validate: port => observabilityProviderContract.validate({ provider: port }) === undefined,
    input: () => ({ path: 'trace.sqlite' }),
    providers: [{ contract: 'ai_trace', id: 'sqlite_trace', contractVersion: 1 }, { contract: 'observability', id: 'sqlite_trace', contractVersion: 1 }],
    standaloneOptions: `{ open() { throw new Error('trace file must be opened lazily'); } }`,
    factoryOptions: { open() { throw new Error('trace file must be opened lazily'); } } },
  'charts-recharts': { browser: { id: 'plugin.recharts', kinds: ['bar', 'line', 'pie'], javascript: 'client/provider.js', stylesheet: 'client/styles.css' } },
  'charts-echarts': { browser: { id: 'plugin.echarts', kinds: ['bar', 'line', 'area', 'pie', 'donut', 'scatter', 'stacked-bar'], javascript: 'client/provider.js', stylesheet: 'client/styles.css' } },
  'diagram-dagre': { browser: { kind: 'diagram', id: 'plugin.dagre', kinds: ['graph', 'er', 'flowchart', 'journey'], javascript: 'client/provider.js', stylesheet: 'client/styles.css' } },
};
const SERVER_IDS = Object.keys(SPECS).filter(id => !isBrowserSpec(SPECS[id]!));
const BROWSER_IDS = Object.keys(SPECS).filter(id => isBrowserSpec(SPECS[id]!));
/** The discovery record a host derives from an artifact's own manifest. */
const discoveryRecord = (manifest: PluginManifest, source: 'built-in' | 'site') =>
  ({ id: manifest.id, name: manifest.name, version: manifest.version, source, status: 'valid' as const, errors: [] });

let root: string;
/** Every provider is independently addressed within this one runtime distribution. */
const distributionDir = (_id: string) => 'provider-plugins';
const providerIds = () => Object.keys(SPECS);
type PackedArtifact = { artifact: string; installedPackage: string; packedPaths: string[] };
const artifacts = new Map<string, PackedArtifact>();
beforeAll(async () => {
  // Node resolution canonicalizes symlinks, including macOS /var → /private/var.
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'provider-artifact-')));
  for (const id of Object.keys(SPECS).sort()) {
    const destinationPackageRoot = path.join(packageRoot, '..', distributionDir(id));
    const outputRoot = path.join(root, id, 'distribution');
    const entry = await buildProviderPlugin({ packageRoot, id, destinationPackageRoot }, { outputRoot });
    // Pack the exact publish file list, then install from extracted bytes. Build already ran above;
    // ignoring lifecycle here prevents npm from rerunning the build against this isolated staging dir.
    for (const filename of ['package.json', 'README.md', 'LICENSE', 'NOTICE']) await copyFile(path.join(destinationPackageRoot, filename), path.join(outputRoot, filename));
    const packed = await exec('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--cache', path.join(root, 'npm-cache')], { cwd: outputRoot });
    const packedFile = parseNpmPackJson({ stdout: packed.stdout });
    const hostRoot = path.join(root, id, 'host');
    const installedPackage = path.join(hostRoot, 'node_modules/@jini-ai', distributionDir(id));
    await mkdir(installedPackage, { recursive: true });
    await exec('tar', ['-xzf', path.join(outputRoot, packedFile.filename), '-C', installedPackage, '--strip-components', '1']);
    const resolve = createRequire(path.join(hostRoot, 'host.cjs')).resolve;
    expect(resolve(`@jini-ai/${distributionDir(id)}/package.json`)).toBe(path.join(installedPackage, 'package.json'));
    artifacts.set(id, { artifact: path.join(installedPackage, entry.path), installedPackage, packedPaths: packedFile.files!.map(file => file.path) });
  }
}, 120_000);
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

/** Source folders without a `jini.plugin.json` are host-side libraries (the `model-proxy-<vendor>` registrations a
 * host injects into the daemon's model proxy): tsc emits them to `dist/`, the host imports them in its own process,
 * and no plugin loader ever sees them, so they have no payload and no spec here. */
async function providerSourceDirs(): Promise<{ plugins: string[]; hostLibraries: string[] }> {
  const dirs = (await readdir(path.join(packageRoot, 'src'), { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('__')).map(entry => entry.name).sort();
  const hasManifest = await Promise.all(dirs.map(dir => readFile(path.join(packageRoot, 'src', dir, 'jini.plugin.json')).then(() => true, () => false)));
  return { plugins: dirs.filter((_, index) => hasManifest[index]), hostLibraries: dirs.filter((_, index) => !hasManifest[index]) };
}

it('packs every provider source as an independently loadable distribution payload, each with a spec here', async () => {
  const { plugins } = await providerSourceDirs();
  expect([...artifacts.keys()]).toEqual(plugins);
  expect([...artifacts.keys()]).toEqual(Object.keys(SPECS).sort());
});

it('observability-sqlite-trace: runs the integrity-sealed CLI from the packed plugin', async () => {
  const { artifact, installedPackage, packedPaths } = artifacts.get('observability-sqlite-trace')!;
  const cli = path.join(artifact, 'trace-run.mjs');
  const manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8')) as PluginManifest;
  expect(packedPaths).toContain(path.relative(installedPackage, cli).split(path.sep).join('/'));
  expect(manifest.integrity['trace-run.mjs']).toBe(`sha256-${createHash('sha256').update(await readFile(cli)).digest('hex')}`);

  const sqlitePath = path.join(root, 'cli-trace.sqlite');
  using database = openTestTraceDatabase(sqlitePath);
  const { db } = database;
  await migrate({ db });
  const incidentId = 'ERR-0123-4567-89AB-CDEF';
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, trace_id, operation, message, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, params: ['jini', 'checkout', 'abc123', incidentId, 'trace-1', 'checkout.save', 'write failed', 100] });

  const opts = { cwd: root, env: { ...process.env, NODE_PATH: '' } };
  const args = [cli, sqlitePath, '--incident', incidentId];
  const human = await exec(process.execPath, args, opts);
  expect(human.stdout).toBe(`1970-01-01T00:00:00.100Z error checkout.save - [ERROR ${incidentId}] write failed\n`);
  const json = await exec(process.execPath, [...args, '--json'], opts);
  expect(JSON.parse(json.stdout)).toEqual({ traces: ['trace-1'], run: [], events: [
    { kind: 'error', app: 'jini', scenario: 'checkout', commit: 'abc123', error_id: incidentId, trace_id: 'trace-1',
      operation: 'checkout.save', message: 'write failed', synthetic: 0, occurred_at: 100, label: null, level: null, span_id: null, stack: null, attributes: '{}',
      code: null, details: null },
  ] });
});

it('publishes every host-library source as an emitted dist/ subpath, never as a plugin payload', async () => {
  const { hostLibraries } = await providerSourceDirs();
  const packageManifest = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8')) as { files: string[] };
  const libraryConfig = JSON.parse(await readFile(path.join(packageRoot, 'tsconfig.lib.json'), 'utf8')) as { files: string[] };
  expect(hostLibraries.length).toBeGreaterThan(0);
  for (const dir of hostLibraries) {
    expect(packageManifest.files).toContain(`dist/${dir}`);
    const entries = dir === 'xai' ? ['media/index.ts', 'routes.ts', 'oauth-port.ts'] : ['index.ts'];
    for (const entry of entries) expect(libraryConfig.files).toContain(`src/${dir}/${entry}`);
    expect(packageManifest.files).not.toContain(`plugins/${dir}`);
  }
});

it('packs the provider NOTICE and integrity-pins its retained copy in the Stripe artifact', async () => {
  const { artifact, installedPackage } = artifacts.get('payments-stripe')!;
  const manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8')) as PluginManifest;
  // retainLicenses sanitizes the package name, including its leading @, to underscores.
  const noticePath = 'licenses/_jini-ai_provider-plugins/NOTICE';
  const notice = await readFile(path.join(artifact, noticePath), 'utf8');
  expect(manifest.integrity[noticePath]).toBe(`sha256-${createHash('sha256').update(notice).digest('hex')}`);
  expect(notice).toContain('Open SaaS');
  expect(notice).toContain('c2c6285bdb14b040584505372ad9bb062a0bca11');
  expect(notice).toContain('Copyright (c) 2023 wasp-lang');
  expect(notice).toContain('Permission is hereby granted, free of charge');
  expect(notice).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
  expect(await readFile(path.join(installedPackage, 'NOTICE'), 'utf8')).toBe(notice);
});

/** Peers the host itself supplies. The tsc-emitted host-side subpaths (`dist/xai/routes.js`, `dist/model-proxy-*`) run in
 * the host's process and import core's route kit and proxy-provider kit at runtime, so the package declares them as
 * peers (one host-owned core instance, never a private copy). No bundled payload may resolve them: the standalone
 * process below proves each payload loads with neither reachable. */
const HOST_SUPPLIED_PEERS = ['@jini-ai/core', '@jini-ai/protocol'];

/** The packed package installs alone: its own name and payload only, isolated, with no runtime dependencies of its own. */
async function assertPackedAlone(required: { pluginId: string; installedPackage: string; packedPaths: string[] }): Promise<{ readonly version: string }> {
  const { pluginId, installedPackage, packedPaths } = required;
  const packageManifest = JSON.parse(await readFile(path.join(installedPackage, 'package.json'), 'utf8'));
  expect(packageManifest.name).toBe(`@jini-ai/${distributionDir(pluginId)}`);
  expect(() => assertPluginPackageIsolation({ manifest: packageManifest, packedPaths, pluginIds: providerIds() })).not.toThrow();
  expect(packedPaths).toEqual(expect.arrayContaining(['package.json', 'README.md', 'LICENSE', 'NOTICE']));
  expect(await readdir(path.join(installedPackage, 'plugins'))).toEqual([pluginId]);
  expect(await readdir(path.dirname(installedPackage))).toEqual([distributionDir(pluginId)]);
  for (const field of ['dependencies', 'optionalDependencies']) expect(Object.keys(packageManifest[field] ?? {})).toEqual([]);
  expect(Object.keys(packageManifest.peerDependencies ?? {}).sort()).toEqual(HOST_SUPPLIED_PEERS);
  return packageManifest;
}

async function assertDigestsMatchBytes(required: { artifact: string; manifest: PluginManifest }): Promise<void> {
  const { artifact, manifest } = required;
  for (const [file, digest] of Object.entries(manifest.integrity)) {
    expect(`sha256-${createHash('sha256').update(await readFile(path.join(artifact, file))).digest('hex')}`).toBe(digest);
  }
}

/** Preview, install and load the artifact through the real host installer and loader under one namespace.
 * The loaded plugin's contributions land in the returned registry; the loader itself must succeed. */
async function installAndLoad(required: { pluginId: string; artifact: string; manifest: PluginManifest; namespace: string; runtimeSdkVersion: string },
  optional: { reviewedBrowserProvider?: boolean } = {}) {
  const { pluginId, artifact, manifest, namespace, runtimeSdkVersion } = required;
  const deps = { ...host, identityNamespace: namespace, tierPolicy, installDir: path.join(root, pluginId, namespace, 'installed'), builtInIds: [],
    repo: { listAll: async () => [] }, conflicts: async () => [], archiveReader: async () => new Map<string, Uint8Array>(),
  };
  const preview = await previewSitePluginInstall({ sourceDir: artifact, deps });
  await installSitePlugin({ sourceDir: artifact, expectedDigest: preview.digest, deps });
  const installedRoot = path.join(deps.installDir, manifest.id, manifest.version);
  const registry = createPluginContributionRegistry({});
  // Site installation proves byte retention, not browser execution trust. The fixture host
  // explicitly reviews its bundled charts, just as the real host must before loading them.
  const browserProviderApprovals = optional.reviewedBrowserProvider ? [{ pluginId: manifest.id, version: manifest.version,
    browserProviders: manifest.browserProviders!, integrity: manifest.integrity }] : [];
  const loaded = await loadPlugin({ manifest, record: discoveryRecord(manifest, optional.reviewedBrowserProvider ? 'built-in' : 'site'),
    browserProviderApprovals,
    entryPath: path.join(installedRoot, 'server/index.mjs'), pluginSdkBinding: { ...binding, runtimeSdkVersion }, tierPolicy,
    verifyDigest: async ({ absoluteFilePath }) => `sha256-${createHash('sha256').update(await readFile(absoluteFilePath)).digest('hex')}`,
    importModule: async () => {
      const entryFile = await snapshotPluginModuleGraph({ pluginRoot: installedRoot, manifest });
      return { exported: (await import(pathToFileURL(entryFile).href)).default };
    },
    providerContributions: { registry, isSelected: () => true },
    coreDeps: { getCurrentEntry() { throw new Error('unused'); }, writeExtField() { throw new Error('unused'); }, attachFilter() { throw new Error('unused'); } },
  });
  if (optional.reviewedBrowserProvider) {
    expect(loaded).toEqual({ loaded: true, browserProviders: expect.any(Array) });
    if (!loaded.loaded) throw new Error(`Browser provider refused: ${loaded.reason}`);
    expect(loaded.browserProviders?.map(({ pluginId: id, version, declaration }) => ({ id, version, declaration })))
      .toEqual(manifest.browserProviders!.map(declaration => ({ id: manifest.id, version: manifest.version, declaration })));
  } else expect(loaded).toEqual({ loaded: true });
  return { registry, installedRoot };
}

async function assertServerManifest(pluginId: string, spec: ServerSpec, packed: PackedArtifact): Promise<PluginManifest> {
  const { artifact, installedPackage, packedPaths } = packed;
  const packageManifest = await assertPackedAlone({ pluginId, installedPackage, packedPaths });
  const manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8')) as PluginManifest;
  expect(manifest).toMatchObject({ id: pluginId, tier: 'tier-3', engine: 1, sdkRange: '^0.1.0 || ^1.0.0', capabilities: ['providers.register'],
    contributes: { providers: spec.providers ?? [{ contract: spec.contract, id: spec.id, contractVersion: 1 }] }, hooks: [], fields: [] });
  expect(manifest.version).toBe(packageManifest.version);
  expect(manifest.integrity['server/index.mjs']).toMatch(/^sha256-[a-f0-9]{64}$/);
  expect(Object.keys(manifest.integrity).some(key => key.startsWith('licenses/'))).toBe(true);
  await assertDigestsMatchBytes({ artifact, manifest });
  return manifest;
}

async function assertStandaloneServer(pluginId: string, spec: ServerSpec, packed: PackedArtifact): Promise<void> {
  const { artifact, installedPackage } = packed;
  // A new Node process, rooted outside the repo with no NODE_PATH (so no vendor SDK is resolvable),
  // can import the actual bytes, register, initialize and dispose.
  const standalone = await exec(process.execPath, ['--input-type=module', '-e', `
    import { createRequire } from 'node:module';
    import { readdirSync } from 'node:fs';
    const resolve = createRequire(${JSON.stringify(pathToFileURL(path.join(installedPackage, 'package.json')).href)}).resolve;
    if (readdirSync(${JSON.stringify(path.dirname(installedPackage))}).join() !== ${JSON.stringify(distributionDir(pluginId))}) throw new Error('sibling plugin available');
    for (const name of [...${JSON.stringify(HOST_SUPPLIED_PEERS)}, 'posthog-node', 'posthog-js', '@sentry/node', 'langfuse', '@opentelemetry/api', '@opentelemetry/sdk-trace-node']) {
      let available = false;
      try { resolve(name); available = true; } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
      if (available) throw new Error('unbundled dependency available: ' + name);
    }
    const {default: plugin} = await import(${JSON.stringify(pathToFileURL(path.join(artifact, 'server/index.mjs')).href)});
    // A manifest may contribute several providers; the spec loads the one it names.
    const registered = []; plugin.definition.setup({providers: {register(value) {registered.push(value);}}});
    const contributed = registered.map(value => ({ contract: value.contract, id: value.id, contractVersion: value.contractVersion ?? 1 }));
    if (JSON.stringify(contributed) !== ${JSON.stringify(JSON.stringify(spec.providers ?? [{ contract: spec.contract, id: spec.id, contractVersion: 1 }]))}) throw new Error('wrong providers: ' + JSON.stringify(contributed));
    const provider = registered.find(value => value.contract === ${JSON.stringify(spec.contract)} && value.id === ${JSON.stringify(spec.id)});
    const resource = await provider.factory(${JSON.stringify(spec.input('standalone'))}, ${spec.standaloneOptions ?? '{}'});
    if (!resource.port) throw new Error('standalone provider failed');
    await resource.dispose({});
  `], { cwd: root, env: { ...process.env, NODE_PATH: '' } });
  expect(standalone.stderr).toBe('');
}

async function assertPackedStripePort(port: PaymentProvider): Promise<void> {
  const send = vi.fn<ProviderContext['httpClient']['send']>();
  const ctx: ProviderContext = { credentials: { webhookSecret: 'whsec_unused' }, account: { providerAccountId: 'acct_1', mode: 'test' },
    httpClient: { send }, now: () => 0, returnUrl: 'https://shop.test/return', cancelUrl: 'https://shop.test/cancel', webhookUrl: 'https://shop.test/hook' };
  expect(await port.verifyWebhook({ rawBody: new TextEncoder().encode('garbage'), headers: {}, ctx }))
    .toMatchObject({ kind: 'rejected', error: { code: 'SIGNATURE_INVALID', retryable: false } });
  expect(send).not.toHaveBeenCalled();
  expect(['charge', 'getCharge', 'refund'].filter(method => method in port)).toEqual([]);
}

async function assertPackedPostHogPort(port: ReturnType<typeof createPostHogProvider>['port'], artifact: string): Promise<void> {
  const { adapter, http } = port.consentAdapter({ path: '/_consent/posthog' });
  expect(adapter).toMatchObject({ kind: 'consent-adapter', category: 'analytics', supportsAnonymous: true,
    src: `/_consent/posthog/${ADAPTER_FILE}`, config: { integrity: POSTHOG_SDK_INTEGRITY, sessionReplay: false } });
  const sdk = await http.handle({ method: 'GET', path: `/sdk-${POSTHOG_BROWSER_VERSION}.js`, body: new Uint8Array(), contentType: '' });
  expect(sdk.status).toBe(200);
  expect(sdk.body).toBe(await readFile(path.join(artifact, 'server', SDK_FILE), 'utf8'));
  expect(`sha256-${createHash('sha256').update(sdk.body).digest('base64')}`).toBe(POSTHOG_SDK_INTEGRITY);
  expect(await http.handle({ method: 'POST', path: '/e/', body: new Uint8Array(), contentType: 'application/json' }))
    .toEqual({ status: 403, body: '' });
  const browserAdapter = await http.handle({ method: 'GET', path: `/${ADAPTER_FILE}`, body: new Uint8Array(), contentType: '' });
  expect(browserAdapter.status).toBe(200);
  expect(browserAdapter.body).toBe(await readFile(path.join(artifact, 'server', ADAPTER_FILE), 'utf8'));
}

const SERVER_SDK_ABIS = [['jini', '0.1.0'], ['com.example.host', '1.0.0']] as const;

async function assertServerSdkAbi(required: {
  pluginId: string; artifact: string; manifest: PluginManifest; spec: ServerSpec; abi: typeof SERVER_SDK_ABIS[number];
}): Promise<void> {
  const { pluginId, artifact, manifest, spec, abi: [namespace, runtimeSdkVersion] } = required;
  const { registry } = await installAndLoad({ pluginId, artifact, manifest, namespace, runtimeSdkVersion });
  const providerHost = createPluginProviderHost({ contributions: registry, contracts: [{ contract: spec.contract, validate: ({ provider }) => spec.validate(provider) ? undefined : 'invalid port',
    ...(spec.context ? { context: spec.context } : {}) }] });
  const lease = (await providerHost.initialize({ contract: spec.contract, id: spec.id, input: spec.input(namespace) }, { factoryOptions: spec.factoryOptions ?? {} }))!;
  expect(spec.validate(lease.port)).toBe(true);
  // These contracts expose extra behavior that must survive the host SDK adapter.
  if (pluginId === 'payments-stripe') await assertPackedStripePort(lease.port as PaymentProvider);
  if (pluginId === 'analytics-posthog') await assertPackedPostHogPort(lease.port as ReturnType<typeof createPostHogProvider>['port'], artifact);
  if (spec.probe) expect(spec.probe(lease.port)).toBe(namespace);
  await providerHost.dispose({});
  if (spec.probe) expect(spec.probe(lease.port)).toBeUndefined();
}

it.each(SERVER_IDS)('%s: packs, installs and loads identical standalone bytes with both host SDK ABIs outside the workspace', async (pluginId) => {
  const spec = SPECS[pluginId]!;
  // The spec union also includes browser fixtures, which have no server factory.
  if (isBrowserSpec(spec)) throw Object.assign(new Error(`${pluginId} is a browser provider and cannot run server artifact checks`), { code: 'artifact_server_fixture_expected' });
  const packed = artifacts.get(pluginId)!;
  const manifest = await assertServerManifest(pluginId, spec, packed);
  await assertStandaloneServer(pluginId, spec, packed);
  for (const abi of SERVER_SDK_ABIS) await assertServerSdkAbi({ pluginId, artifact: packed.artifact, manifest, spec, abi });
}, 60_000);

/** The packed Stripe entry, installed and loaded through the real host installer, with a contract the caller shapes. */
async function stripeProviderHost(required: { namespace: string; context?: Readonly<Record<string, unknown>> }) {
  const { artifact } = artifacts.get('payments-stripe')!;
  const manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8')) as PluginManifest;
  const { registry } = await installAndLoad({ pluginId: 'payments-stripe', artifact, manifest, namespace: required.namespace, runtimeSdkVersion: '0.1.0' });
  return createPluginProviderHost({ contributions: registry, contracts: [{ contract: 'payments', validate: ({ provider }) => paymentsProviderContract.validate({ provider }),
    ...(required.context ? { context: required.context } : {}) }] });
}

it('payments-stripe: the packed entry builds its errors from the helpers the domain registered, not from a copy', async () => {
  const built: unknown[] = [];
  const context = { ...paymentsProviderContract.context,
    paymentError: (...args: Parameters<typeof paymentsProviderContract.context.paymentError>) => {
      const error = paymentsProviderContract.context.paymentError(...args);
      built.push(error);
      return error;
    } };
  const host = await stripeProviderHost({ namespace: 'stripe-context', context });
  const lease = (await host.initialize({ contract: 'payments', id: 'stripe', input: {} }))!;
  const send = vi.fn<ProviderContext['httpClient']['send']>();
  const ctx: ProviderContext = { credentials: { webhookSecret: 'whsec_unused' }, account: { providerAccountId: 'acct_1', mode: 'test' },
    httpClient: { send }, now: () => 0, returnUrl: 'https://shop.test/return', cancelUrl: 'https://shop.test/cancel', webhookUrl: 'https://shop.test/hook' };
  const result = await (lease.port as PaymentProvider).verifyWebhook({ rawBody: new TextEncoder().encode('garbage'), headers: {}, ctx });
  expect(result).toMatchObject({ kind: 'rejected', error: { code: 'SIGNATURE_INVALID' } });
  expect(built).toHaveLength(1);
  expect((result as { error: unknown }).error).toBe(built[0]);
  await host.dispose({});
}, 60_000);

it('payments-stripe: initialize fails with the typed configuration error when the contract registers no helpers', async () => {
  const host = await stripeProviderHost({ namespace: 'stripe-no-context' });
  await expect(host.initialize({ contract: 'payments', id: 'stripe', input: {} })).rejects.toMatchObject({
    code: 'payments_stripe_context_missing', details: 'optional.context is missing: paymentError, moneyProblem',
  });
}, 60_000);

/** A packed observability or analytics entry, installed through the real host installer, with a contract the caller shapes. */
async function packedProviderHost(required: { pluginId: string; contract: string; namespace: string; context?: Readonly<Record<string, unknown>> }) {
  const { artifact } = artifacts.get(required.pluginId)!;
  const manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8')) as PluginManifest;
  const { registry } = await installAndLoad({ pluginId: required.pluginId, artifact, manifest, namespace: required.namespace, runtimeSdkVersion: '0.1.0' });
  return createPluginProviderHost({ contributions: registry, contracts: [{ contract: required.contract, validate: () => undefined, ...(required.context ? { context: required.context } : {}) }] });
}

it.each([
  ['observability-opentelemetry', 'opentelemetry', 'observability', 'observability_opentelemetry_context_missing', 'optional.context / optional.scope is missing: redactOperationAttributes, errorType, redactLabel, describeReportedError, describeTelemetryFailure, resolveObservabilityConfig, scope'],
  ['observability-sentry', 'sentry', 'observability', 'observability_sentry_context_missing', 'optional.context is missing: redactOperationAttributes, describeReportedError, describeTelemetryFailure'],
] as const)('%s: initialize fails with the typed configuration error when the host binds no helpers', async (pluginId, id, contract, code, details) => {
  const host = await packedProviderHost({ pluginId, contract, namespace: `${pluginId}-no-context` });
  await expect(host.initialize({ contract, id, input: SPECS[pluginId] && !isBrowserSpec(SPECS[pluginId]!) ? (SPECS[pluginId] as ServerSpec).input('x') : {} })).rejects.toMatchObject({ code, details });
}, 60_000);

it('analytics-posthog: initialize fails with the typed configuration error when the host binds no telemetry classifier', async () => {
  const host = await packedProviderHost({ pluginId: 'analytics-posthog', contract: 'product_analytics', namespace: 'posthog-no-context' });
  await expect(host.initialize({ contract: 'product_analytics', id: 'posthog', input: (SPECS['analytics-posthog'] as ServerSpec).input('x') })).rejects.toMatchObject({
    code: 'analytics_posthog_context_missing', details: 'optional.describeTelemetryFailure is missing',
  });
}, 60_000);

/** Every import left in a built file, as esbuild's own parser sees it (strings and comments never count). */
async function remainingImports(required: { file: string }): Promise<string[]> {
  const result = await build({ entryPoints: [required.file], bundle: true, write: false, metafile: true, external: ['*'], logLevel: 'silent' });
  return Object.values(result.metafile.outputs).flatMap(output => output.imports.map(entry => entry.path));
}

it.each(BROWSER_IDS)('%s: packs, installs, loads and admits identical browser-only bytes with both host SDK ABIs outside the workspace', async (pluginId) => {
  const spec = SPECS[pluginId]!;
  if (!isBrowserSpec(spec)) throw new Error(`${pluginId} is a server provider`);
  const { artifact, installedPackage, packedPaths } = artifacts.get(pluginId)!;
  const packageManifest = await assertPackedAlone({ pluginId, installedPackage, packedPaths });
  const manifest = JSON.parse(await readFile(path.join(artifact, 'jini.plugin.json'), 'utf8')) as PluginManifest;
  expect(manifest).toMatchObject({ id: pluginId, tier: 'tier-3', engine: 1, sdkRange: '^0.1.0 || ^1.0.0', capabilities: [], hooks: [], fields: [] });
  expect(manifest.contributes?.providers).toBeUndefined();
  const { kind = 'chart', ...browser } = spec.browser;
  expect(manifest.browserProviders).toEqual([{ kind, contractVersion: 1, ...browser }]);
  expect(manifest.version).toBe(packageManifest.version);
  const clientFiles = [spec.browser.javascript, ...(spec.browser.stylesheet ? [spec.browser.stylesheet] : [])];
  for (const file of ['server/index.mjs', ...clientFiles]) expect(manifest.integrity[file]).toMatch(/^sha256-[a-f0-9]{64}$/);
  expect(Object.keys(manifest.integrity).some(key => key.startsWith('licenses/'))).toBe(true);
  await assertDigestsMatchBytes({ artifact, manifest });
  expect(validateBrowserProviders({ browserProviders: manifest.browserProviders, integrity: manifest.integrity })).toEqual([]);
  // Browser assets load as standalone modules: no import of any kind may remain, in script or stylesheet.
  for (const file of clientFiles) expect(await remainingImports({ file: path.join(artifact, file) })).toEqual([]);
  // A new Node process outside the repo imports the no-op server entry: setup registers nothing and does not throw.
  const standalone = await exec(process.execPath, ['--input-type=module', '-e', `
    import { createRequire } from 'node:module';
    import { readdirSync } from 'node:fs';
    const resolve = createRequire(${JSON.stringify(pathToFileURL(path.join(installedPackage, 'package.json')).href)}).resolve;
    if (readdirSync(${JSON.stringify(path.dirname(installedPackage))}).join() !== ${JSON.stringify(distributionDir(pluginId))}) throw new Error('sibling plugin available');
    for (const name of [...${JSON.stringify(HOST_SUPPLIED_PEERS)}, 'recharts', 'react', 'react-dom', 'echarts', 'zrender']) {
      let available = false;
      try { resolve(name); available = true; } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
      if (available) throw new Error('chart library available: ' + name);
    }
    const {default: plugin} = await import(${JSON.stringify(pathToFileURL(path.join(artifact, 'server/index.mjs')).href)});
    plugin.definition.setup({providers: {register() { throw new Error('browser provider registered a server provider'); }}});
  `], { cwd: root, env: { ...process.env, NODE_PATH: '' } });
  expect(standalone.stderr).toBe('');
  for (const [namespace, runtimeSdkVersion] of [['jini', '0.1.0'], ['com.example.host', '1.0.0']] as const) {
    const { registry, installedRoot } = await installAndLoad({ pluginId, artifact, manifest, namespace, runtimeSdkVersion }, { reviewedBrowserProvider: true });
    expect(registry.list({}).flatMap(row => row.providers ?? [])).toEqual([]);
    // Host admission of the retained bytes, with an approval pinning the packaged declaration and full integrity map.
    const admission = await admitBrowserProviderAssets({ record: discoveryRecord(manifest, 'built-in'), manifest, pluginRoot: installedRoot,
      approvals: [{ pluginId: manifest.id, version: manifest.version, browserProviders: manifest.browserProviders!, integrity: manifest.integrity }] });
    if (!admission.admitted) throw new Error(`not admitted: ${admission.reason}`);
    const assets = admission.providers.flatMap(provider => provider.assets);
    expect(assets.map(asset => asset.path)).toEqual(clientFiles);
    for (const asset of assets) expect(Buffer.from(asset.readBytes({})).equals(await readFile(path.join(artifact, asset.path)))).toBe(true);
  }
}, 60_000);

// The built bytes, not the source: React and Recharts bundled into one module draw real SVG, and the
// patched y axis (whole counts end at the largest count; Tovu 194095b1a) survives the build.
it('charts-recharts: the built client bundle mounts and draws a bar chart with whole-number ticks', async () => {
  const { artifact } = artifacts.get('charts-recharts')!;
  const dom = await openBuiltChart({ javascript: path.join(artifact, 'client/provider.js') });
  try {
    const spec = { kind: 'bar', data: [{ status: 'Draft', count: 1 }, { status: 'Published', count: 0 }], categoryKey: 'status', series: [{ key: 'count' }] };
    const { element, destroy } = await dom.draw({ spec });
    await vi.waitFor(() => expect(element.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value').length).toBeGreaterThan(0));
    expect(element.querySelector('figure')?.getAttribute('data-chart-provider')).toBe('plugin.recharts');
    // A zero-height rectangle has no SVG shape; the category and its value must still survive.
    expect(element.querySelectorAll('.recharts-bar-rectangle')).toHaveLength(1);
    expect(Array.from(element.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value'), tick => tick.textContent)).toEqual(['Draft', 'Published']);
    expect(Array.from(element.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')).map(tick => tick.textContent)).toEqual(['0', '1']);
    const application = element.querySelector('[role="application"]')!;
    expect(application).not.toBeNull();
    application.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector('.jini-chart-tooltip-value')?.textContent).toBe('1'));
    application.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector('.jini-chart-tooltip-value')?.textContent).toBe('0'));
    expect(element.querySelector('[role="tooltip"]')?.textContent).toContain('Published');
    destroy();
    expect(element.children).toHaveLength(0);
  } finally { dom.close(); }
}, 60_000);
