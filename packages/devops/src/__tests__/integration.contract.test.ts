import { expandManifest } from '../../../../scripts/lib/exports-map.mjs';
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import * as sourceControl from '../source-control/entry.js';
import * as staticExport from '../static-export/entry.js';
import * as electron from '../packaging/electron/entry.js';
import { bindSourceControlCredentials, bindSourceControlCredentialStore } from '../source-control/site/credential-bindings.js';
import * as agentJobs from '../agent-jobs/entry.js';
import { createSiteBackupServiceBindings } from '../backup/site/service-bindings.js';
import { createSiteBackupModelFacingErrors } from '../backup/site/tool-registrations.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const subpaths = {
  './backup/plan-store': 'backup/plan-store.node',
  './source-control': 'source-control/entry',
  './static-export': 'static-export/entry',
  './static-export/node': 'static-export/node-adapters',
  './packaging/electron': 'packaging/electron/entry',
  './packaging/electron/typescript': 'packaging/electron/typescript',
  './agent-jobs': 'agent-jobs/entry',
  './backup/site/service-bindings': 'backup/site/service-bindings',
};

test('publishes the credential host binding factories with universal runtime metadata', () => {
  expect(typeof bindSourceControlCredentials).toBe('function');
  expect(typeof bindSourceControlCredentialStore).toBe('function');
  const manifest = expandManifest(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), root);
  const entry = 'source-control/site/credential-bindings';
  expect(manifest.jini.entries[`./${entry}`]).toBe('universal');
  expect(manifest.exports[`./${entry}`]).toEqual({
    types: `./dist/${entry}.d.ts`, import: `./dist/${entry}.js`, default: `./dist/${entry}.js`,
  });
});

test('each extracted subpath has matching declarations, ESM and runtime metadata', () => {
  const manifest = expandManifest(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), root);
  for (const [name, entry] of Object.entries(subpaths)) {
    expect(manifest.exports[name]).toEqual({ types: `./dist/${entry}.d.ts`, import: `./dist/${entry}.js`, default: `./dist/${entry}.js` });
    expect(manifest.jini.entries[name]).toBe('node');
  }
  // push-jobs imports nothing from node, so it ships as a universal entry.
  expect(manifest.exports['./backup/push-jobs']).toEqual({ types: './dist/backup/push-jobs.d.ts', import: './dist/backup/push-jobs.js', default: './dist/backup/push-jobs.js' });
  expect(manifest.jini.entries['./backup/push-jobs']).toBe('universal');
  // devops loads typescript itself, only when a source check runs, and names it when it is missing.
  // Importing a subpath must not need it, so it is an optional peer and never an install-time dependency.
  // This replaces the earlier rule:
  // > devops loads typescript itself, so it installs it rather than asking the host to.
  expect(manifest.dependencies.typescript).toBeUndefined();
  expect(manifest.peerDependencies.typescript).toBe('^5.6.0 || ^6.0.0');
  expect(manifest.peerDependenciesMeta.typescript).toEqual({ optional: true });
});

test('public entry points expose orchestration', () => {
  expect(typeof sourceControl.commitSiteToSourceControl).toBe('function');
  expect(typeof staticExport.exportSite).toBe('function');
  expect(typeof electron.verifyAsarAgainstSource).toBe('function');
  expect(typeof agentJobs.runAgentJobs).toBe('function');
  expect(typeof createSiteBackupServiceBindings).toBe('function');
  expect(typeof createSiteBackupModelFacingErrors).toBe('function');
});

test('static-site screen and controller subpaths retain browser runtime metadata and declarations', () => {
  const manifest = expandManifest(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), root);
  for (const entry of ['StaticSiteTab', 'hooks/use-static-export.hooks', 'hooks/use-static-publish.hooks', 'hooks/use-publish-credentials.hooks']) {
    const subpath = `./deploy/react/${entry}`;
    expect(manifest.exports[subpath]).toEqual({
      types: `./dist/deploy/react/${entry}.d.ts`,
      import: `./dist/deploy/react/${entry}.js`,
      default: `./dist/deploy/react/${entry}.js`,
    });
    expect(manifest.jini.entries[subpath]).toBe('browser');
  }
});





