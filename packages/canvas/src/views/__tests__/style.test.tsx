import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCanvasCatalog, type CanvasDocument } from '../core/index.js';
import { CanvasEditor, CanvasNodeSettings, type CanvasEditorPorts } from '../index.js';

const { catalog } = createCanvasCatalog({ catalogId: 'page', manifests: [], buildCatalog: buildA2uiCatalogFromRegistry });
const document: CanvasDocument = { version: 1, catalogId: 'page', title: 'Page', nodes: [{ id: 'root', component: 'Column', props: {} }] };
const read = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8');

describe('views stylesheet', () => {
  it('is exported and copied by the build', () => {
    const manifest = JSON.parse(read('../../../package.json')) as { exports: Record<string, unknown>; scripts: { build: string } };
    expect(manifest.exports['./views/style.css']).toBe('./dist/views/style.css');
    expect(manifest.scripts.build).toContain("'src/views/style.css', 'dist/views/style.css'");
  });

  it('styles only class names the editor draws', async () => {
    const ports: CanvasEditorPorts = {
      catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'id' }, newNodeId: () => 'new', palette: [],
      render: () => null, store: { load: async () => ({ revision: '1', document }), save: async () => ({ status: 'saved', page: { revision: '2', document } }) },
    };
    const view = render(<>
      <CanvasEditor pageId="page" ports={ports} />
      <CanvasNodeSettings catalog={catalog} document={document} node={document.nodes[0]!} apply={() => true} close={() => {}} />
    </>);
    await screen.findByRole('region', { name: 'Page editor' });
    const styled = new Set(read('../style.css').match(/\.jini-canvas-[a-z-]+/g));
    expect(styled.size).toBeGreaterThan(0);
    for (const selector of styled) expect(view.container.querySelector(selector), selector).not.toBeNull();
  });
});
