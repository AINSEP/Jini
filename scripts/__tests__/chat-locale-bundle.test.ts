import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { CHAT_DICTIONARIES } from '../../packages/chat/src/i18n/dictionaries/index.js';

it('keeps English in the chat entry and splits each other locale into its own chunk', async () => {
  const { metafile } = await build({
    entryPoints: { chat: fileURLToPath(new URL('../../packages/chat/src/react/components/JiniChatProvider.tsx', import.meta.url)) },
    bundle: true,
    splitting: true,
    format: 'esm',
    packages: 'external',
    outdir: 'out',
    write: false,
    metafile: true,
  });

  const entry = metafile.outputs['out/chat.js'];
  assert(entry);
  const dictionaryFiles = Object.keys(entry.inputs).filter(path => path.includes('/i18n/dictionaries/'));
  expect(dictionaryFiles.map(path => path.split('/').at(-1)).sort()).toEqual(['en.ts', 'load.ts']);

  const locales = Object.keys(CHAT_DICTIONARIES).filter(locale => locale !== 'en');
  const lazyImports = entry.imports.filter(dependency => dependency.kind === 'dynamic-import');
  const lazyLocaleFiles = lazyImports.map(({ path }) => metafile.outputs[path]?.entryPoint?.split('/').at(-1));
  expect(lazyLocaleFiles.sort()).toEqual(locales.map(locale => `${locale}.ts`).sort());
});
