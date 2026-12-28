import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { discoverJiniPackages, publishOrder } from '../lib/pack-jini-packages.js';
import { installCanvasHost, packCanvasHost, runCanvasHost } from '../testing/canvas-browser-fixture.js';
import { copyRuntimeTree, fixture, pack, packages, run } from '../testing/packed-fixture.js';

interface PackedManifest {
  exports: Record<string, { types: string; import: string } | string>;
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
    const target = manifest.exports[entry];
    if (!target || typeof target === 'string') throw new Error(`Missing JavaScript export for ${entry}`);
    const adapter = target.import;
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
    import { createDesignCanvas, type CanvasBoardItem, type CanvasFlowTransition, type CanvasGrid, type CanvasGuide, type CanvasMeasurePort, type CanvasPathOpsPort, type CanvasRenderPort, type CanvasScreenInspection, type CanvasScreenLint, type CanvasStore, type DesignCommandInput } from '@jini-ai/canvas';
    const grids: readonly CanvasGrid[] = [{ id: 'square', kind: 'square', step: 8 }];
    const guides: readonly CanvasGuide[] = [{ id: 'left', axis: 'x', position: 24 }];
    const base = { boardId: 'demo', screenId: 'start', expectedRevision: 0 };
    const setGrid: DesignCommandInput<'design.screen.setGrid'> = { ...base, grids };
    const setGuides: DesignCommandInput<'design.screen.setGuides'> = { ...base, guides };
    const inspect: DesignCommandInput<'design.screen.inspect'> = { boardId: 'demo', screenId: 'start', handle: 'title' };
    const result: CanvasScreenInspection = {
      revision: 0, screenId: 'start', handle: 'title', ancestors: [], ancestryComplete: false,
      declarations: [{ property: 'gap', value: '8px', important: false }], references: [], matches: [], measurementCoverage: 'unbound',
    };
    const lint: DesignCommandInput<'design.screen.lint'> = { boardId: 'demo' };
    const lintResult: CanvasScreenLint = { revision: 0, findings: [], coverage: [], truncated: false };
    void [setGrid, setGuides, inspect, result, lint, lintResult];
    const store: CanvasStore = {
      read: async () => undefined, checkpoints: async () => [], commit: async () => false, finishTurn: async () => {},
    };
    function pathOf(item: CanvasBoardItem) {
      return item.kind === 'vector' ? item.path.d : undefined;
    }
    const vector: CanvasBoardItem = {
      kind: 'vector', id: 'shape', x: 0, y: 0, width: 10, height: 10,
      fill: '#000000', stroke: 'none',
      path: { d: 'M 0 0 L 10 0 L 10 10 Z', fillRule: 'nonzero', viewWidth: 10, viewHeight: 10 },
    };
    void pathOf(vector);
    const pathOps: CanvasPathOpsPort = {
      normalize: async () => ({ path: vector.path, bounds: { x: 0, y: 0, width: 10, height: 10 } }),
      combine: async ({ operands }) => ({ path: operands[0]!.path, bounds: operands[0]!.frame }),
    };
    const transition: CanvasFlowTransition = { kind: 'push', durationMs: 200, easing: 'linear', direction: 'up' };
    const link: DesignCommandInput<'design.flow.link'> = {
      boardId: 'board', expectedRevision: 0, screenId: 'home', handle: 'open', hotspotId: 'open',
      action: 'overlay', targetId: 'detail', trigger: 'hover', transition,
    };
    void link;
    const render: CanvasRenderPort = {
      render: async ({ format }) => {
        const rasterOrPdf: 'png' | 'pdf' = format;
        return { mime: rasterOrPdf === 'png' ? 'image/png' : 'application/pdf', bytes: Uint8Array.of(1) };
      },
      renderSvg: async ({ screenId }, { signal }) => {
        signal.throwIfAborted();
        return { mime: 'image/svg+xml', bytes: new TextEncoder().encode(screenId) };
      },
    };
    const measure: CanvasMeasurePort = {
      measure: async ({ handles }, { signal }) => {
        signal.throwIfAborted();
        return handles.map(handle => ({ handle, box: { x: 0, y: 20, width: 100, height: 60 }, styles: { display: 'block' } }));
      },
    };
    const input: DesignCommandInput<'design.export.svg'> = { boardId: 'board', screenId: 'screen', expectedRevision: 0 };
    void createDesignCanvas({
      store, render, measure, pathOps, html: { elements: () => [] }, policy: { authorize: () => 'deny' },
      output: { put: async ({ mime }) => mime },
    });
    void input;
  `);
  expectHeadlessTypecheck(dir, workspaceRoot);
}

function expectHeadlessTypecheck(dir: string, workspaceRoot: string, file = 'consumer.ts'): void {
  const tsc = run(workspaceRoot, "process.stdout.write(import.meta.resolve('typescript/bin/tsc'));");
  expect(tsc.status, tsc.stderr).toBe(0);
  const result = spawnSync(process.execPath, [fileURLToPath(tsc.stdout), '--noEmit', '--strict',
    '--lib', 'ES2023', '--types', 'node', '--module', 'NodeNext', file], { cwd: dir, encoding: 'utf8' });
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

  it('loads a headless root before any optional peer and keeps SQL and capture opt-in', async () => {
    const dir = fixture('canvas-headless-');
    try {
      await pack(dir, 'canvas');
      await pack(dir, 'core');
      const root = run(dir, `
        import assert from 'node:assert/strict';
        import * as canvas from '@jini-ai/canvas';
        assert.equal(typeof document, 'undefined');
        assert.equal(typeof canvas.createDesignCanvas, 'function');
        assert.equal(typeof canvas.stepFlow, 'function');
        assert.equal(canvas.designCommandSchemas['design.screen.setGrid'].properties.grids.maxItems, 8);
        assert.equal(canvas.designCommandSchemas['design.screen.setGuides'].properties.guides.maxItems, 200);
        const inspect = canvas.designCommandSchemas['design.screen.inspect'];
        assert.deepEqual(inspect.required, ['boardId', 'screenId', 'handle']);
        assert.equal(inspect.additionalProperties, false);
        assert.equal(canvas.createSqlCanvasStore, undefined);
        assert.equal(canvas.createBrowserCapture, undefined);
        assert.equal(canvas.createBrowserMeasure, undefined);
        assert.equal(canvas.createBrowserLint, undefined);
        assert.throws(() => import.meta.resolve('axe-core'), { code: 'ERR_MODULE_NOT_FOUND' });
        assert.equal(canvas.createBrowserSvg, undefined);
        assert.equal(canvas.PrototypePlayer, undefined);
      `);
      expect(root.status, root.stderr || root.stdout).toBe(0);
      expectDomFreeTypes(dir);
      const playerWithoutReact = run(dir, "import '@jini-ai/canvas/prototype';");
      expect(playerWithoutReact.status).not.toBe(0);
      expect(playerWithoutReact.stderr).toContain("Cannot find package 'react'");
      copyRuntimeTree(dir, 'react', join(packages, 'canvas', 'node_modules', 'react'));
      const player = run(dir, `
        import assert from 'node:assert/strict';
        import { PrototypePlayer } from '@jini-ai/canvas/prototype';
        assert.equal(typeof PrototypePlayer, 'function');
      `);
      expect(player.status, player.stderr || player.stdout).toBe(0);

      const missing = run(dir, "import '@jini-ai/canvas/adapters/browser-capture';");
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain("Cannot find package 'html2canvas-pro'");

      for (const peer of ['kysely', 'html2canvas-pro']) copyRuntimeTree(dir, peer, join(packages, 'canvas', 'node_modules', peer));
      const optional = run(dir, `
        import assert from 'node:assert/strict';
        import { createSqlCanvasStore, canvasMigrations } from '@jini-ai/canvas/sql';
        import { createBrowserCaptureScreenshot, createBrowserLint, createBrowserMeasure, createBrowserSvg } from '@jini-ai/canvas/adapters/browser-capture';
        assert.equal(typeof createSqlCanvasStore, 'function');
        assert.deepEqual(canvasMigrations.map(step => step.id), [
          '0001_canvas_boards_and_checkpoints', '0002_canvas_thumbnail_render_signature',
        ]);
        assert.equal(typeof createBrowserCaptureScreenshot, 'function');
        assert.equal(typeof createBrowserMeasure, 'function');
        assert.equal(typeof createBrowserLint, 'function');
        assert.equal(typeof createBrowserSvg, 'function');
      `);
      expect(optional.status, optional.stderr || optional.stdout).toBe(0);

      const missingAxe = run(dir, "import '@jini-ai/canvas/adapters/axe';");
      expect(missingAxe.stderr).toContain("Cannot find package 'axe-core'");
      copyRuntimeTree(dir, 'axe-core', join(packages, 'canvas', 'node_modules', 'axe-core'));
      const audit = run(dir, `
        import assert from 'node:assert/strict';
        import { createAxeAudit } from '@jini-ai/canvas/adapters/axe';
        assert.equal(typeof createAxeAudit().run, 'function');
      `);
      expect(audit.status, audit.stderr || audit.stdout).toBe(0);

      const missingSnap = run(dir, "import '@jini-ai/canvas/adapters/grida-snap';");
      expect(missingSnap.status).not.toBe(0);
      expect(missingSnap.stderr).toContain("Cannot find package '@grida/cmath'");
      copyRuntimeTree(dir, '@grida/cmath', join(packages, 'canvas', 'node_modules', '@grida/cmath'));
      const snap = run(dir, `
        import assert from 'node:assert/strict';
        import { createGridaSnap } from '@jini-ai/canvas/adapters/grida-snap';
        assert.equal(typeof document, 'undefined');
        assert.deepEqual(createGridaSnap().snap({ axis: 'x', moving: [0], targets: [2], threshold: 2.5 }), {
          delta: 2, hits: [{ movingIndex: 0, targetIndex: 0 }],
        });
      `);
      expect(snap.status, snap.stderr || snap.stdout).toBe(0);
      writeFileSync(join(dir, 'snap-consumer.ts'), `
        import { createGridaSnap } from '@jini-ai/canvas/adapters/grida-snap';
        const delta: number = createGridaSnap().snap({ axis: 'x', moving: [0], targets: [2], threshold: 2.5 }).delta;
        void delta;
      `);
      expectHeadlessTypecheck(dir, fileURLToPath(new URL('../../', import.meta.url)), 'snap-consumer.ts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('keeps scan-only consumers independent of the parser and exposes analysis through the packed adapter', async () => {
    const dir = fixture('canvas-source-');
    try {
      await pack(dir, 'canvas');
      await pack(dir, 'core');
      const scanOnly = run(dir, `
        import assert from 'node:assert/strict';
        import { createCanvasHtmlPort } from '@jini-ai/canvas';
        assert.throws(() => import.meta.resolve('parse5'), { code: 'ERR_MODULE_NOT_FOUND' });
        const scan = () => ({ topLevel: [], regions: [{
          tag: 'p', handle: 'a', start: 0, end: 31, innerStart: 26, innerEnd: 27,
        }] });
        const port = createCanvasHtmlPort({ scan });
        assert.equal(port.analyze, undefined);
        assert.deepEqual(port.elements({ html: '<p data-agent-element="a">x</p>' }), [
          { handle: 'a', start: 0, openEnd: 26, inner: { start: 26, end: 27 }, text: { start: 26, end: 27 } },
        ]);
      `);
      expect(scanOnly.status, scanOnly.stderr || scanOnly.stdout).toBe(0);
      copyRuntimeTree(dir, 'parse5', join(packages, 'canvas', 'node_modules', 'parse5'));
      const withAnalysis = run(dir, `
        import assert from 'node:assert/strict';
        import { createSourceAnalysis } from '@jini-ai/canvas/adapters/parse5';
        assert.equal(typeof document, 'undefined');
        assert.deepEqual(createSourceAnalysis()({ html: '<b>A &amp; B</b>' }).nodes[0].inner, { start: 3, end: 12 });
      `);
      expect(withAnalysis.status, withAnalysis.stderr || withAnalysis.stdout).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);

  it('runs Paper geometry in disposable workers from the packed Node entry', async () => {
    const dir = fixture('canvas-paper-');
    try {
      await pack(dir, 'canvas');
      copyRuntimeTree(dir, 'paper', join(packages, 'canvas', 'node_modules', 'paper'));
      const geometry = run(dir, `
        import assert from 'node:assert/strict';
        const watchdog = setTimeout(() => process.exit(1), 10000);
        watchdog.unref();
        assert.equal(typeof document, 'undefined');
        assert.equal(typeof window, 'undefined');
        const { createPaperPathOps } = await import('@jini-ai/canvas/adapters/paper');
        const { contains, parseSVGPath } = await import('paper/boolean');
        const port = createPaperPathOps();
        const square = 'M 0 0 L 10 0 L 10 10 L 0 10 Z';
        const { path } = await port.normalize({ d: square, fillRule: 'nonzero' });
        const operand = (x, width = 10) => ({ path, frame: { x, y: 0, width, height: 10 } });
        for (const [operation, x, width] of [
          ['intersect', 6, 4], ['union', 0, 16], ['subtract', 0, 6], ['exclude', 0, 16],
        ]) {
          const result = await port.combine({ operation, operands: [operand(0), operand(6)] });
          assert.deepEqual(result.bounds, { x, y: 0, width, height: 10 }, operation);
          const region = { paths: parseSVGPath(result.path.d), fillRule: result.path.fillRule };
          assert.equal(contains(region, [7 - x, 5]), ['intersect', 'union'].includes(operation), operation);
          assert.equal(contains(region, [1 - x, 5]), operation !== 'intersect', operation);
        }
        const scaled = await port.combine({ operation: 'intersect', operands: [operand(0, 20), operand(16)] });
        assert.deepEqual(scaled.bounds, { x: 16, y: 0, width: 4, height: 10 });
        const cubic = await port.normalize({ d: 'M 0 0 C 0 20 10 20 10 0 Z', fillRule: 'nonzero' });
        assert.equal(cubic.bounds.height, 15);
        assert.match(cubic.path.d, /C/);
        const hole = await port.normalize({
          d: 'M 0 0 L 20 0 L 20 20 L 0 20 Z M 5 5 L 15 5 L 15 15 L 5 15 Z',
          fillRule: 'evenodd',
        });
        const region = { paths: parseSVGPath(hole.path.d), fillRule: hole.path.fillRule };
        assert.equal(contains(region, [2, 2]), true);
        assert.equal(contains(region, [10, 10]), false);
        await assert.rejects(port.combine({ operation: 'intersect', operands: [operand(0), operand(20)] }),
          { code: 'canvas.vector.empty', message: /intersect produced no filled area/ });
        const controller = new AbortController();
        const pending = port.normalize({ d: square, fillRule: 'nonzero' }, { signal: controller.signal });
        controller.abort();
        await assert.rejects(pending, error => error === controller.signal.reason);
        await assert.rejects(createPaperPathOps({ timeoutMs: 1 }).normalize({ d: square, fillRule: 'nonzero' }),
          { code: 'canvas.vector.timeout', message: /Path calculation exceeded 1 ms/ });
        assert.equal(typeof document, 'undefined');
        assert.equal(typeof window, 'undefined');
        // The subprocess can exit by itself only after all workers have been disposed.
      `);
      expect(geometry.status, geometry.stderr || geometry.stdout).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it('ships only the completed entries, sample boards and adapter styles', async () => {
    const dir = fixture('canvas-');
    try {
      await pack(dir, 'canvas');
      await pack(dir, 'core');
      const installed = join(dir, 'node_modules', '@jini-ai', 'canvas');
      const manifest = readManifest(installed);
      expect(Object.keys(manifest.exports).sort()).toEqual([
        '.', './adapters/axe', './adapters/browser-capture', './adapters/excalidraw', './adapters/excalidraw/fonts', './adapters/grapesjs', './adapters/grida-snap', './adapters/paper', './adapters/parse5', './annotation-canvas',
        './board', './document-editor', './document-editor/style.css', './html-editor', './panels', './prototype', './settings-form', './sketch-editor', './sql', './views', './views/core', './views/style.css',
      ]);
      for (const target of Object.values(manifest.exports)) {
        // A stylesheet export points directly to an asset and has no type declaration.
        if (typeof target === 'string') {
          expect(existsSync(join(installed, target)), target).toBe(true);
          continue;
        }
        const { types, import: runtime } = target;
        expect(existsSync(join(installed, types)), types).toBe(true);
        expect(existsSync(join(installed, runtime)), runtime).toBe(true);
      }
      for (const name of ['event-schedule.json', 'resource-checkout.json']) {
        expect(existsSync(join(installed, 'examples', name)), name).toBe(true);
      }
      for (const peer of ['react', 'react-dom']) {
        copyRuntimeTree(dir, peer, join(packages, 'canvas', 'node_modules', peer));
      }
      const inspection = run(dir, `
        import assert from 'node:assert/strict';
        import { createElement } from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ComponentPanel, InspectPanel, LayoutPanel } from '@jini-ai/canvas/panels';
        const component = renderToStaticMarkup(createElement(ComponentPanel, {
          board: { components: [], instances: [] },
          selection: null, labels: { title: 'Component', emptySelection: 'Select an element' },
        }));
        assert.equal(component, '<section aria-label="Component"><h3>Component</h3><p>Select an element</p></section>');
        const layout = renderToStaticMarkup(createElement(LayoutPanel, {
          selection: null, labels: { title: 'Layout', emptySelection: 'Select an element' },
        }));
        assert.equal(layout, '<section aria-label="Layout"><h3>Layout</h3><p>Select an element</p></section>');
        const html = renderToStaticMarkup(createElement(InspectPanel, {
          selection: null, labels: { title: 'Inspect element', emptySelection: 'Select an element' },
        }));
        assert.equal(html, '<section aria-label="Inspect element" style="overflow-wrap:anywhere"><h3>Inspect element</h3><p>Select an element</p></section>');
      `);
      expect(inspection.status, inspection.stderr).toBe(0);
      expectEditorStyles(installed, manifest);
      await pack(dir, 'ui');
      const uiDir = join(dir, 'node_modules', '@jini-ai', 'ui');
      const ui = readManifest(uiDir);
      for (const key of ['./sketch-editor', './html-editor', './annotation-canvas']) {
        expect(Object.keys(ui.exports)).not.toContain(key);
      }
      const renderer = ui.exports['./renderers'];
      if (!renderer || typeof renderer === 'string') throw new Error('Missing JavaScript export for ./renderers');
      expect(readFileSync(join(uiDir, renderer.types), 'utf8')).not.toContain('annotation-canvas');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('runs packed core and discovery without optional peers', async () => {
    const dir = fixture('canvas-views-');
    try {
      copyRuntimeTree(dir, '@jini-ai/canvas', join(packages, 'canvas'));
      for (const name of ['core', 'protocol', 'canvas']) await pack(dir, name);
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

      await pack(dir, 'ui');
      const discovery = run(dir, `
        import assert from 'node:assert/strict';
        import { buildA2uiCatalogFromRegistry, nativeDataTableManifest } from '@jini-ai/ui/interactive-ui/manifests';
        import { createCanvasCatalog } from '@jini-ai/canvas/views/core';
        const { query } = createCanvasCatalog({ catalogId: 'demo', manifests: [nativeDataTableManifest], buildCatalog: buildA2uiCatalogFromRegistry });
        assert.ok(query.describe({ id: nativeDataTableManifest.id }).propsSchema.required.includes('rows'));
        assert.throws(() => import.meta.resolve('react'), { code: 'ERR_MODULE_NOT_FOUND' });
      `);
      expect(discovery.status, discovery.stderr || discovery.stdout).toBe(0);

    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('installed Canvas browser fixture', () => {
  let packed: string;
  let tarballs: readonly string[];
  beforeAll(async () => {
    packed = fixture('canvas-tarballs-');
    tarballs = await packCanvasHost({ destination: packed });
    expect(tarballs).toHaveLength(4);
  }, 120_000);
  afterAll(() => { if (packed) rmSync(packed, { recursive: true, force: true }); });

  it('packs UI runtime styles but leaves test and build artifacts out', () => {
    const ui = tarballs.find(file => basename(file).startsWith('jini-ai-ui-'));
    expect(ui).toBeDefined();
    const manifest = spawnSync('tar', ['-tzf', ui!], { encoding: 'utf8' });
    expect(manifest.status, manifest.stderr).toBe(0);
    expect(manifest.stdout.split('\n')).toContain('package/dist/styles/admin.css');
    expect(manifest.stdout).not.toMatch(/\/(?:__tests__|test-support)\/|\.test\.(?:js|d\.ts)$|\.map$|\/\.npmignore$/mu);
  });

  it.each(['18.3.1', '19.2.7'])('renders an inert preview before hydration with React %s', async react => {
    const directory = fixture('canvas-ssr-');
    try {
      await installCanvasHost({ directory, tarballs, react });
      const result = await runCanvasHost({ directory, entry: 'preview-ssr.mjs', args: [react.split('.')[0]!] });
      expect(result.stderr).toBe('');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 120_000);

  it('edits and saves using only installed tarballs and renders real Row and Column layouts', async () => {
    const directory = fixture('canvas-browser-');
    try {
      await installCanvasHost({ directory, tarballs, react: '19.2.7' }, { browser: true });
      await runCanvasHost({ directory, entry: 'browser.mjs' });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 150_000);

  it('types the optional drawing SVG contract from installed tarballs', async () => {
    const directory = fixture('canvas-drawing-');
    try {
      await installCanvasHost({ directory, tarballs, react: '19.2.7' });
      writeFileSync(join(directory, 'drawing.mts'), `
        import type { SketchEditorEnginePort, SketchEditorProps } from '@jini-ai/canvas/sketch-editor';
        import type { SketchExportToSvgOptions, SketchSvgExport } from '@jini-ai/canvas/adapters/excalidraw';

        declare const pngEngine: Pick<SketchEditorEnginePort, 'Excalidraw' | 'MainMenu' | 'exportToBlob'>;
        const legacy: SketchEditorEnginePort = pngEngine;
        const upgraded: SketchEditorEnginePort = {
          ...legacy,
          exportToSvg: async (_scene: SketchExportToSvgOptions) =>
            document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
        };
        const host: Pick<SketchEditorProps, 'dependencies' | 'onExportSvg'> = {
          dependencies: { engine: upgraded },
          onExportSvg: async ({ bytes, mime }: SketchSvgExport) => {
            const blob: Blob = new Blob([new Uint8Array(bytes)], { type: mime });
            void blob;
          },
        };
        void host;
      `);
      const tsc = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url));
      const result = spawnSync(process.execPath, [tsc, '--noEmit', '--strict', '--skipLibCheck',
        '--exactOptionalPropertyTypes', '--lib', 'ES2023,DOM', '--module', 'NodeNext', 'drawing.mts'],
      { cwd: directory, encoding: 'utf8' });
      expect(result.status, result.stderr || result.stdout).toBe(0);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 120_000);
});
