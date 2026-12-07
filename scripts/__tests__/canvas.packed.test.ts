import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { discoverJiniPackages, publishOrder } from '../lib/pack-jini-packages.js';
import { fixture, pack, packages, run } from '../testing/packed-fixture.js';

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

  it('loads a peer-free root and ships only the completed editor entries and adapter styles', () => {
    const dir = fixture('canvas-');
    try {
      pack(dir, 'canvas');
      const result = run(dir, "import '@jini-ai/canvas';");
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout).toBe('');
      const installed = join(dir, 'node_modules', '@jini-ai', 'canvas');
      const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
      expect(Object.keys(manifest.exports).sort()).toEqual([
        '.', './adapters/excalidraw', './adapters/grapesjs', './annotation-canvas', './html-editor', './sketch-editor',
      ]);
      for (const { types, import: runtime } of Object.values(manifest.exports) as { types: string; import: string }[]) {
        expect(existsSync(join(installed, types)), types).toBe(true);
        expect(existsSync(join(installed, runtime)), runtime).toBe(true);
      }
      for (const [entry, css] of [
        ['./adapters/excalidraw', '@excalidraw/excalidraw/index.css'],
        ['./adapters/grapesjs', 'grapesjs/dist/css/grapes.min.css'],
      ] as const) {
        const adapter = manifest.exports[entry].import;
        expect(readFileSync(join(installed, adapter), 'utf8')).toContain(css);
        expect(manifest.sideEffects).toContain(adapter);
        // The peer tarball owns the vendor asset, so the browser build must be able to resolve it.
        const resolution = run(join(packages, 'canvas'), `console.log(import.meta.resolve(${JSON.stringify(css)}))`);
        expect(resolution.status, resolution.stderr).toBe(0);
        expect(existsSync(fileURLToPath(resolution.stdout.trim()))).toBe(true);
      }
      pack(dir, 'ui');
      const uiDir = join(dir, 'node_modules', '@jini-ai', 'ui');
      const ui = JSON.parse(readFileSync(join(uiDir, 'package.json'), 'utf8'));
      for (const key of ['./sketch-editor', './html-editor', './annotation-canvas']) {
        expect(Object.keys(ui.exports)).not.toContain(key);
      }
      expect(readFileSync(join(uiDir, ui.exports['./renderers'].types), 'utf8')).not.toContain('annotation-canvas');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
