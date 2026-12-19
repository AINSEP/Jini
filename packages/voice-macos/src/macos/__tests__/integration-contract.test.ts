import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { createSpeechBridge } from '../../desktop/preload/speech-bridge.js';
import { speechChannels } from '../../desktop/preload/channels.js';
import { ensureHelperCompiled } from '../index.js';

it('publishes speech subpaths with explicit runtime metadata and copies the native asset', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  const legacy = JSON.parse(readFileSync(new URL('../../../../voice/package.json', import.meta.url), 'utf8'));
  const entries: Record<string, [string, string]> = {
    './desktop': ['desktop/index', 'desktop'],
    './desktop/preload': ['desktop/preload/index', 'desktop'],
    '.': ['macos/index', 'node'],
  };
  for (const [subpath, [entry, runtime]] of Object.entries(entries)) {
    const expected = { types: `./dist/${entry}.d.ts`, import: `./dist/${entry}.js`, default: `./dist/${entry}.js` };
    // The Electron condition lets the packed guard verify the preload file without running it in Node.
    expect(manifest.exports[subpath]).toEqual(subpath === './desktop/preload' ? { ...expected, electron: expected.import } : expected);
    expect(manifest.jini.entries[subpath]).toBe(runtime);
    const legacySubpath = subpath === '.' ? './macos' : subpath;
    expect(legacy.exports[legacySubpath]).toEqual(manifest.exports[subpath]);
    expect(legacy.jini.entries[legacySubpath]).toBe(runtime);
  }
  expect(manifest.exports['./speech-helper.swift']).toBe('./dist/macos/speech-helper.swift');
  expect(legacy.exports['./macos/speech-helper.swift']).toBe(manifest.exports['./speech-helper.swift']);
  expect(manifest.jini.entries['./speech-helper.swift']).toBe('node');
  expect(legacy.jini.entries['./macos/speech-helper.swift']).toBe('node');
  expect(manifest.scripts.build).toContain('cp src/macos/speech-helper.swift dist/macos/speech-helper.swift');
  expect(fileURLToPath(new URL('../speech-helper.swift', import.meta.url))).toMatch(/speech-helper\.swift$/);
});

it('maps object-argument speech invocation to the unchanged native payload', async () => {
  const wire: unknown[][] = [];
  const bridge = createSpeechBridge({ channelNamespace: 'host:voice', ipcRenderer: {
    invoke: async ({ channel }, { args = [] } = {}) => { wire.push([channel, ...args]); return { text: 'hello', elapsedMs: 1 }; },
  } });
  await bridge.isAvailable();
  expect(await bridge.transcribe({ samples: [0], sampleRate: 16000 })).toEqual({ text: 'hello', elapsedMs: 1 });
  expect(wire).toEqual([['host:voice:isAvailable'], ['host:voice:transcribe', [0], 16000]]);
  expect(speechChannels({ channelNamespace: 'other:voice' }).transcribe).toBe('other:voice:transcribe');
});

it('compiles the native helper through object-argument filesystem and process ports', async () => {
  const calls: unknown[] = [];
  expect(await ensureHelperCompiled({
    fs: { existsSync: ({ path }) => { calls.push({ path }); return false; }, mkdirSync: (args, options) => { calls.push([args, options]); } },
    execFileAsync: async args => { calls.push(args); return { stdout: '' }; },
    sourcePath: '/host/helper.swift', binaryPath: '/host/bin/helper', compilerPath: '/usr/bin/swiftc',
    messages: { compilerMissing: 'missing', compilerFailed: ({ stderr }) => stderr, invalidOutput: ({ stdout }) => stdout, cannotTranscribe: ({ reason }) => reason, recognitionFailed: ({ reason }) => reason },
  })).toEqual({ ok: true });
  expect(calls).toEqual([{ path: '/host/bin/helper' }, [{ path: '/host/bin' }, { recursive: true }], { file: '/usr/bin/swiftc', args: ['-O', '/host/helper.swift', '-o', '/host/bin/helper'] }]);
});
