import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { discoverJiniPackages, publishOrder } from '../lib/pack-jini-packages.js';
import { copyRuntimeTree, fixture, pack, packages, run } from '../testing/packed-fixture.js';

interface PackedManifest {
  exports: Record<string, { types: string; import: string }>;
  sideEffects: readonly string[];
}

function readManifest(directory: string): PackedManifest {
  return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as PackedManifest;
}

function expectEditorStyles(installed: string, manifest: PackedManifest): void {
  for (const [entry, css] of [
    ['./adapters/excalidraw', '@excalidraw/excalidraw/index.css'],
    ['./adapters/grapesjs', 'grapesjs/dist/css/grapes.min.css'],
  ] as const) {
    const adapter = manifest.exports[entry]!.import;
    expect(readFileSync(join(installed, adapter), 'utf8')).toContain(css);
    expect(manifest.sideEffects).toContain(adapter);
    // The peer tarball owns the vendor asset, so the browser build must be able to resolve it.
    const resolution = spawnSync(process.execPath, ['--conditions=browser', '--conditions=production', '--input-type=module', '-e',
      `console.log(import.meta.resolve(${JSON.stringify(css)}))`], { cwd: join(packages, 'canvas'), encoding: 'utf8' });
    expect(resolution.status, resolution.stderr).toBe(0);
    expect(existsSync(fileURLToPath(resolution.stdout.trim()))).toBe(true);
  }
}

function expectDomFreeTypes(dir: string): void {
  const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url));
  copyRuntimeTree(dir, '@types/node', join(workspaceRoot, 'node_modules', '@types', 'node'));
  writeFileSync(join(dir, 'consumer.ts'), `
    import { createDesignCanvas, type CanvasStore } from '@jini-ai/canvas';
    const store: CanvasStore = {
      read: async () => undefined, checkpoints: async () => [], commit: async () => false, finishTurn: async () => {},
    };
    void createDesignCanvas({ store, html: { elements: () => [] }, policy: { authorize: () => 'deny' } });
  `);
  const tsc = run(workspaceRoot, "process.stdout.write(import.meta.resolve('typescript/bin/tsc'));");
  expect(tsc.status, tsc.stderr).toBe(0);
  const result = spawnSync(process.execPath, [fileURLToPath(tsc.stdout), '--noEmit', '--strict',
    '--lib', 'ES2023', '--types', 'node', '--module', 'NodeNext', 'consumer.ts'], { cwd: dir, encoding: 'utf8' });
  expect(result.status, result.stderr || result.stdout).toBe(0);
}

describe('packed Canvas consumers', () => {
  it('discovers Canvas and orders its workspace peers before it for publishing', () => {
    const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url));
    const registry = discoverJiniPackages({ workspaceRoot });
    const order = publishOrder({ registry, names: ['@jini-ai/canvas'] });
    const canvasIndex = order.indexOf('@jini-ai/canvas');
    expect(order.indexOf('@jini-ai/ui')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('@jini-ai/ui')).toBeLessThan(canvasIndex);
    expect(order.indexOf('@jini-ai/core')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('@jini-ai/core')).toBeLessThan(canvasIndex);
  });

  it('loads a headless root before any optional peer and keeps SQL and capture opt-in', () => {
    const dir = fixture('canvas-headless-');
    try {
      pack(dir, 'canvas');
      pack(dir, 'core');
      const root = run(dir, `
        import assert from 'node:assert/strict';
        import * as canvas from '@jini-ai/canvas';
        assert.equal(typeof document, 'undefined');
        assert.equal(typeof canvas.createDesignCanvas, 'function');
        assert.equal(typeof canvas.stepFlow, 'function');
        assert.equal(canvas.createSqlCanvasStore, undefined);
        assert.equal(canvas.createBrowserCapture, undefined);
      `);
      expect(root.status, root.stderr || root.stdout).toBe(0);
      expectDomFreeTypes(dir);
      const missing = run(dir, "import '@jini-ai/canvas/adapters/browser-capture';");
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain("Cannot find package 'html2canvas-pro'");

      for (const peer of ['kysely', 'html2canvas-pro']) copyRuntimeTree(dir, peer, join(packages, 'canvas', 'node_modules', peer));
      const optional = run(dir, `
        import assert from 'node:assert/strict';
        import { createSqlCanvasStore, canvasMigrations } from '@jini-ai/canvas/sql';
        import { createBrowserCaptureScreenshot } from '@jini-ai/canvas/adapters/browser-capture';
        assert.equal(typeof createSqlCanvasStore, 'function');
        assert.deepEqual(canvasMigrations.map(step => step.id), [
          '0001_canvas_boards_and_checkpoints', '0002_canvas_thumbnail_render_signature',
        ]);
        assert.equal(typeof createBrowserCaptureScreenshot, 'function');
      `);
      expect(optional.status, optional.stderr || optional.stdout).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('ships only the completed entries, sample boards and adapter styles', () => {
    const dir = fixture('canvas-');
    try {
      pack(dir, 'canvas');
      const installed = join(dir, 'node_modules', '@jini-ai', 'canvas');
      const manifest = readManifest(installed);
      expect(Object.keys(manifest.exports).sort()).toEqual([
        '.', './adapters/browser-capture', './adapters/excalidraw', './adapters/grapesjs', './annotation-canvas',
        './board', './html-editor', './sketch-editor', './sql', './views', './views/core',
      ]);
      for (const { types, import: runtime } of Object.values(manifest.exports)) {
        expect(existsSync(join(installed, types)), types).toBe(true);
        expect(existsSync(join(installed, runtime)), runtime).toBe(true);
      }
      for (const name of ['event-schedule.json', 'resource-checkout.json']) {
        expect(existsSync(join(installed, 'examples', name)), name).toBe(true);
      }
      expectEditorStyles(installed, manifest);
      pack(dir, 'ui');
      const uiDir = join(dir, 'node_modules', '@jini-ai', 'ui');
      const ui = readManifest(uiDir);
      for (const key of ['./sketch-editor', './html-editor', './annotation-canvas']) {
        expect(Object.keys(ui.exports)).not.toContain(key);
      }
      expect(readFileSync(join(uiDir, ui.exports['./renderers']!.types), 'utf8')).not.toContain('annotation-canvas');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('runs packed core without optional peers, then renders a packed browser consumer', () => {
    const dir = fixture('canvas-views-');
    try {
      copyRuntimeTree(dir, '@jini-ai/canvas', join(packages, 'canvas'));
      for (const name of ['core', 'protocol', 'canvas']) pack(dir, name);
      const core = run(dir, `
        import assert from 'node:assert/strict';
        import { createLabCatalog } from '@jini-ai/protocol/a2ui';
        import { compileCanvas } from '@jini-ai/canvas/views/core';
        const runtime = createLabCatalog({});
        const value = { version: 1, catalogId: runtime.catalogId, title: 'Packed',
          nodes: [{ id: 'root', component: 'Text', props: { text: 'No browser peers' } }] };
        assert.equal(compileCanvas({ value, catalog: { runtime }, surfaceId: 'page' }).ok, true);
        assert.throws(() => import.meta.resolve('react'), { code: 'ERR_MODULE_NOT_FOUND' });
        assert.throws(() => import.meta.resolve('@jini-ai/ui/a2ui'), { code: 'ERR_MODULE_NOT_FOUND' });
      `);
      expect(core.status, core.stderr || core.stdout).toBe(0);

      pack(dir, 'ui');
      const discovery = run(dir, `
        import assert from 'node:assert/strict';
        import { buildA2uiCatalogFromRegistry, nativeDataTableManifest } from '@jini-ai/ui/interactive-ui/manifests';
        import { createCanvasCatalog } from '@jini-ai/canvas/views/core';
        const { query } = createCanvasCatalog({ catalogId: 'demo', manifests: [nativeDataTableManifest], buildCatalog: buildA2uiCatalogFromRegistry });
        assert.ok(query.describe({ id: nativeDataTableManifest.id }).propsSchema.required.includes('rows'));
        assert.throws(() => import.meta.resolve('react'), { code: 'ERR_MODULE_NOT_FOUND' });
      `);
      expect(discovery.status, discovery.stderr || discovery.stdout).toBe(0);

      const require = createRequire(join(packages, 'canvas', 'package.json'));
      for (const name of ['react', 'react-dom']) {
        copyRuntimeTree(dir, name, dirname(require.resolve(`${name}/package.json`)));
      }
      const browser = run(dir, `
        import assert from 'node:assert/strict';
        import { createElement } from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { A2uiSurfaceRenderer, buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
        import { createCanvasCatalog } from '@jini-ai/canvas/views/core';
        import { CanvasEditor, ViewCanvas } from '@jini-ai/canvas/views';
        const { catalog } = createCanvasCatalog({ catalogId: 'demo', manifests: [], buildCatalog: buildA2uiCatalogFromRegistry });
        const document = { version: 1, catalogId: 'demo', title: 'Packed',
          nodes: [{ id: 'root', component: 'Text', props: { text: 'Rendered from a tarball' } }] };
        const ports = { catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'action' },
          render: props => createElement(A2uiSurfaceRenderer, { ...props, registry: { resolveById: () => null } }) };
        assert.equal(typeof CanvasEditor, 'function');
        assert.match(renderToStaticMarkup(createElement(ViewCanvas, { pageId: 'page', document, ports })), /Rendered from a tarball/);
      `);
      expect(browser.status, browser.stderr || browser.stdout).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
