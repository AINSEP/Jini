// @vitest-environment node
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse5SourceRanges } from '../adapters/parse5/index.js';
import { findEditorBlockOpening } from '../html-editor/editor-blocks.js';

it('finds an opening tag from the parse5 entry without bundling the page builder or styles', async () => {
  const html = '<section id="hero">Welcome</section>';
  expect(findEditorBlockOpening({ html, sourceRanges: parse5SourceRanges, target: {
    id: 'hero', tagName: 'section', occurrenceIndex: 0,
  } })).toMatchObject({ start: 0, end: 19 });

  const { metafile } = await build({
    entryPoints: [fileURLToPath(new URL('../adapters/parse5/index.ts', import.meta.url))],
    bundle: true, platform: 'browser', format: 'esm', write: false, metafile: true,
  });
  const graph = Object.keys(metafile!.inputs);
  expect(graph.some(input => /parse5\/.+index\.js$/.test(input))).toBe(true);
  expect(graph.filter(input => /(?:^|[/\\])grapesjs(?:[/\\]|@)|\.css$/.test(input))).toEqual([]);
});
