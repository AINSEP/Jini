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

function moduleRuntime(manifest: PackedManifest, entry: string): string {
  const value = manifest.exports[entry];
  if (typeof value === 'string' || !value) throw new Error(`Expected module export for ${entry}`);
  return value.import;
}

function expectEditorStyles(installed: string, manifest: PackedManifest): void {
  for (const [entry, css] of [
    ['./adapters/excalidraw', '@excalidraw/excalidraw/index.css'],
    ['./adapters/grapesjs', 'grapesjs/dist/css/grapes.min.css'],
  ] as const) {
    const adapter = moduleRuntime(manifest, entry);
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
    import { createDesignCanvas, type CanvasGrid, type CanvasGuide, type CanvasStore, type DesignCommandInput } from '@jini-ai/canvas';
    const grids: readonly CanvasGrid[] = [{ id: 'square', kind: 'square', step: 8 }];
    const guides: readonly CanvasGuide[] = [{ id: 'left', axis: 'x', position: 24 }];
    const base = { boardId: 'demo', screenId: 'start', expectedRevision: 0 };
    const setGrid: DesignCommandInput<'design.screen.setGrid'> = { ...base, grids };
    const setGuides: DesignCommandInput<'design.screen.setGuides'> = { ...base, guides };
    void [setGrid, setGuides];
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
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('ships only the completed entries, sample boards and adapter styles', async () => {
    const dir = fixture('canvas-');
    try {
      await pack(dir, 'canvas');
      const installed = join(dir, 'node_modules', '@jini-ai', 'canvas');
      const manifest = readManifest(installed);
      expect(Object.keys(manifest.exports).sort()).toEqual([
        '.', './adapters/browser-capture', './adapters/excalidraw', './adapters/grapesjs', './adapters/grida-snap', './annotation-canvas',
        './board', './document-editor', './document-editor/style.css', './html-editor', './sketch-editor', './sql', './views', './views/core',
      ]);
      for (const entry of Object.values(manifest.exports)) {
        const files = typeof entry === 'string' ? [entry] : [entry.types, entry.import];
        for (const file of files) expect(existsSync(join(installed, file)), file).toBe(true);
      }
      for (const name of ['event-schedule.json', 'resource-checkout.json']) {
        expect(existsSync(join(installed, 'examples', name)), name).toBe(true);
      }
      expectEditorStyles(installed, manifest);
      await pack(dir, 'ui');
      const uiDir = join(dir, 'node_modules', '@jini-ai', 'ui');
      const ui = readManifest(uiDir);
      for (const key of ['./sketch-editor', './html-editor', './annotation-canvas']) {
        expect(Object.keys(ui.exports)).not.toContain(key);
      }
      const renderers = ui.exports['./renderers'];
      if (!renderers || typeof renderers === 'string') throw new Error('Expected module export for ./renderers');
      expect(readFileSync(join(uiDir, renderers.types), 'utf8')).not.toContain('annotation-canvas');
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
});
