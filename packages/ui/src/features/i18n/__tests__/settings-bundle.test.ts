// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('ships only English with the settings loaders imported from the public barrel', async () => {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const result = await build({
    absWorkingDir: root,
    stdin: {
      contents: 'export { settingsDialogFallback, settingsDialogLoaders } from "./src/index.ts"',
      resolveDir: root,
    },
    bundle: true, format: 'esm', splitting: true, metafile: true, packages: 'external',
    write: false, outdir: 'dist', minify: true,
  });
  const outputs = result.metafile.outputs;
  const initial = new Set(Object.keys(outputs).filter(key => outputs[key]?.entryPoint === '<stdin>'));
  for (const key of initial) {
    for (const edge of outputs[key]!.imports) {
      if (!edge.external && edge.kind === 'import-statement') initial.add(edge.path);
    }
  }
  const files = [...initial].flatMap(key => Object.keys(outputs[key]!.inputs));
  expect(files.filter(path => path.includes('/dictionaries/settings-dialog.'))).toEqual([
    'src/features/i18n/dictionaries/settings-dialog.en.ts',
  ]);
});
