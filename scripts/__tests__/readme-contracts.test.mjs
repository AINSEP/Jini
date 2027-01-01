import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tsrs = join(dirname(createRequire(import.meta.url).resolve('tsrs/package.json')), 'bin/tsrs');

function compileExample(pkg, marker, host = '') {
  const dir = join(root, 'packages', pkg);
  const readme = readFileSync(join(dir, 'README.md'), 'utf8');
  const blocks = [...readme.matchAll(/^```(tsx?)\n([\s\S]*?)^```/gm)];
  const matches = blocks.filter(([, , source]) => source.includes(marker));
  assert.equal(matches.length, 1, marker);
  // Use the package's own exports and installed peers, including its built declarations.
  const work = mkdtempSync(join(dir, '.readme-'));
  try {
    writeFileSync(join(work, 'example.' + matches[0][1]), host + '\n' + matches[0][2]);
    writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, jsx: 'react-jsx', verbatimModuleSyntax: true, types: ['node'], noEmit: true, target: 'es2023', module: 'nodenext', skipLibCheck: true },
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

test('the panel example accepts JSX in the documented language', () => {
  compileExample('admin', 'const usersPanel', `
    import type { ReactNode } from 'react';
    declare function Users(): ReactNode;
  `);
});

test('the secrets example accepts host icons and copy', () => {
  compileExample('admin', 'const secrets = security', `
    import { security, type SecurityModuleOptions } from '@jini-ai/admin/security/react';
    declare const reactModuleUi: Parameters<typeof security>[0]['ui'];
    declare const { ChipField, clipboard }: Parameters<typeof security>[0];
    declare const hostTranslator: NonNullable<SecurityModuleOptions['t']>;
    declare const hostScopeCopy: NonNullable<SecurityModuleOptions['rootKeyScopeNotice']>;
    declare function Glyph(): React.ReactNode;
    declare function hostCode(error: unknown): string;
    declare function hostPublicDetail(error: unknown): string;
  `);
});

test('the reference tool builder can be passed to the host', () => {
  compileExample('daemon', 'buildConversationReferenceTools', `
    declare const references: Parameters<typeof buildConversationReferenceTools>[0]['references'];
    declare const otherLocalTools: ReturnType<typeof buildConversationReferenceTools>;
  `);
});

test('the tool confirmation callback is a valid host policy', () => {
  compileExample('mcp', 'controlNames?.includes("Publish")');
});
