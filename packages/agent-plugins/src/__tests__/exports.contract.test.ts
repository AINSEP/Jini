import { test, expect } from 'vitest';
import { readFile, access } from 'node:fs/promises';
import * as root from '../index.js';
import * as manifest from '../lifecycle/manifest.js';
import * as lifecycle from '../lifecycle/index.js';
import * as zip from '../lifecycle/yauzl-archive-reader.js';
import { bindAgentPluginMemoryHost } from '../site/plugin-memory.js';
import { createPluginExportSource } from '../site/exports/source.js';

test('runtime metadata and export targets agree for every code entry', async () => {
  const packageRoot = new URL('../../', import.meta.url);
  const pkg = JSON.parse(await readFile(new URL('package.json', packageRoot), 'utf8'));
  for (const [subpath, entry, runtime] of [
    ['.', 'index', 'universal'],
    ['./manifest', 'lifecycle/manifest', 'universal'],
    ['./site/plugin-memory', 'site/plugin-memory', 'node'],
    ['./site/exports/source', 'site/exports/source', 'universal'],
    ['./lifecycle', 'lifecycle/index', 'node'],
    ['./lifecycle/yauzl', 'lifecycle/yauzl-archive-reader', 'node'],
    ['./lifecycle/tools', 'lifecycle/tools/index', 'node'],
    ['./admin-surfaces', 'admin-surfaces/index', 'universal'],
    ['./admin-surfaces/client', 'admin-surfaces/surface-client', 'universal'],
    ['./plugin-ui', 'plugin-ui/index', 'universal'],
  ] as const) {
    expect(pkg.exports[subpath]).toEqual({ types: `./dist/${entry}.d.ts`, import: `./dist/${entry}.js`, default: `./dist/${entry}.js` });
    expect(pkg.jini.entries[subpath]).toBe(runtime);
    await access(new URL(`src/${entry}.ts`, packageRoot));
  }
  expect(Object.keys(pkg.jini.entries).sort()).toEqual(Object.keys(pkg.exports).sort());
  // The archive reader, compatibility checks, and tool validation load their own runtime libraries.
  for (const [dependency, range] of Object.entries({ yauzl: '^3.4.0', semver: '^7.8.6', '@cfworker/json-schema': '^4.1.1' })) {
    expect(pkg.dependencies[dependency]).toBe(range);
    expect(pkg.peerDependencies).not.toHaveProperty(dependency);
    expect(pkg.peerDependenciesMeta).not.toHaveProperty(dependency);
  }
});

test('the Office package is not asked of users, and the published declarations type-check without it', async () => {
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(pkg.dependencies).not.toHaveProperty('@jini-ai/office');
  expect(pkg.peerDependencies).not.toHaveProperty('@jini-ai/office');
  const declarations = await readFile(new URL('../../office/pdf/page.d.mts', import.meta.url), 'utf8');
  // The payload's own sources import Office types, so importing them would need it too.
  expect(declarations.match(/^import .*$/gm)).toEqual(["import type { ComponentType } from 'react';"]);
});

test('barrels expose callable facades without leaking internal composition factories', () => {
  expect(typeof root.validatePluginManifest).toBe('function');
  expect(typeof bindAgentPluginMemoryHost).toBe('function');
  expect(typeof createPluginExportSource).toBe('function');
  expect(typeof root.validateMcpManifest).toBe('function');
  expect(typeof manifest.parseAgentPluginManifest).toBe('function');
  expect(typeof manifest.parseAgentPluginMcpConfig).toBe('function');
  expect(typeof manifest.validatePluginManifest).toBe('function');
  expect(typeof lifecycle.createAgentPluginLifecycle).toBe('function');
  expect(typeof lifecycle.isAgentPluginName).toBe('function');
  // The Node effects live in `@jini-ai/node-adapters/agent-plugins` (R11a); no subpath here exports them.
  expect(lifecycle).not.toHaveProperty('createNodeAgentPluginEffects');
  expect(lifecycle).not.toHaveProperty('withExclusiveFileLock');
  expect(typeof zip.createYauzlAgentPluginArchiveReader).toBe('function');
  expect(lifecycle).not.toHaveProperty('createInstallModule');
  expect(lifecycle).not.toHaveProperty('createActivationModule');
});
