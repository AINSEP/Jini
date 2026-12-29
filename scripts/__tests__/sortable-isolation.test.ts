import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { extractImports, listSourceFiles } from '../lib/walk-imports.js';

it('keeps the sortable core and UI re-export free of React, Radix, and dnd-kit imports', () => {
  const core = fileURLToPath(new URL('../../packages/core/src/sortable/', import.meta.url));
  const ui = fileURLToPath(new URL('../../packages/ui/src/features/sortable/index.ts', import.meta.url));
  const files = listSourceFiles({ dir: core }, { includeJavaScript: true });
  expect(files).toContain(fileURLToPath(new URL('index.ts', new URL('../../packages/core/src/sortable/', import.meta.url))));
  const forbidden = /^(?:react(?:-dom)?(?:\/|$)|@radix-ui\/|@dnd-kit\/|radix-ui(?:\/|$))/;
  expect([...files, ui].flatMap(absFilePath => extractImports({ absFilePath }))
    .filter(({ specifier }) => forbidden.test(specifier))).toEqual([]);
}, 60_000);
