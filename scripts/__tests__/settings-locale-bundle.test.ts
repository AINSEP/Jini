import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('keeps non-English settings dictionaries out of the initial dependency graph', async () => {
  const { metafile } = await build({
    entryPoints: { settings: 'packages/ui/src/features/i18n/dictionaries/load.ts' },
    bundle: true, splitting: true, format: 'esm', packages: 'external',
    outdir: 'out', write: false, metafile: true,
  });
  const initial = new Set(['out/settings.js']);
  for (const path of initial) {
    const output = metafile.outputs[path]!;
    for (const dependency of output.imports) {
      if (!dependency.external && dependency.kind === 'import-statement') initial.add(dependency.path);
    }
  }
  const dictionaries = [...initial].flatMap(path => Object.keys(metafile.outputs[path]!.inputs))
    .filter(path => path.includes('/dictionaries/settings-dialog.'));
  expect(dictionaries.map(path => path.split('/').at(-1))).toEqual(['settings-dialog.en.ts']);
});
