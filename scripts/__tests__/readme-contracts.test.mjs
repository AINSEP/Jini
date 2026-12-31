import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tsrs = join(dirname(createRequire(import.meta.url).resolve('tsrs/package.json')), 'bin/tsrs');

function compileExample(pkg, marker, host = '') {
  const dir = join(root, 'packages', pkg);
  const readme = readFileSync(join(dir, 'README.md'), 'utf8');
  const blocks = [...readme.matchAll(/^```ts\n([\s\S]*?)^```/gm)];
  const matches = blocks.filter(([, source]) => source.includes(marker));
  assert.equal(matches.length, 1, marker);
  // Use the package's own exports and installed peers, including its built declarations.
  const work = mkdtempSync(join(dir, '.readme-'));
  try {
    writeFileSync(join(work, 'example.mts'), host + '\n' + matches[0][1]);
    writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, verbatimModuleSyntax: true, types: ['node'], noEmit: true, target: 'es2023', module: 'nodenext', skipLibCheck: true },
    }));
    const result = spawnSync(process.execPath, [tsrs, '-p', work], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test('the page discovery example uses public handle and driver exports', () => {
  compileExample('agentic', 'executePageCapability');
});

test('the registry example supplies a usable writer', () => {
  compileExample('sidecar', 'writeDaemonRegistryRecord');
});

test('the manifest example passes all required host bindings', () => {
  compileExample('plugins', 'validateManifest', `
    declare const host: Parameters<typeof validateManifest>[0];
    const { manifest, folderName, builtInIds, identityNamespace, pluginSdkBinding,
      capabilityVocabulary, declarativeContentTypes, coreOwnerName } = host;
  `);
});

test('the loopback example uses supported receiver options', () => {
  compileExample('oauth', 'startLoopbackAuthorizationReceiver', `
    declare const deps: object, identity: object;
    declare function beginAuthorizationCode(input: object): Promise<{ state: string, authorizationUrl: string }>;
    declare function openSystemBrowser(url: string): Promise<void>;
    declare function completeAuthorizationCode(input: object): Promise<unknown>;
  `);
});

test('the chat quick start works with type stripping and verbatim imports', () => {
  compileExample('chat', "{ ChatMessage } from '@jini-ai/chat/core'");
});
