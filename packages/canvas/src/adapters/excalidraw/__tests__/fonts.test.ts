import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { copyExcalidrawFonts } from '../fonts.js';

it('serves copied Excalidraw fonts from the host override without adding a CDN fallback', async () => {
  const publicDir = await mkdtemp(join(tmpdir(), 'canvas-fonts-'));
  try {
    const directory = await copyExcalidrawFonts({ publicDir, assetDirectory: 'draw' });
    const entry = createRequire(import.meta.url).resolve('@excalidraw/excalidraw');
    const name = 'Virgil/Virgil-Regular.woff2';
    expect(directory).toBe(join(publicDir, 'draw', 'fonts'));
    expect(await readFile(join(directory, name))).toEqual(await readFile(join(dirname(entry), 'fonts', name)));
    const construct = vi.fn();
    vi.stubGlobal('EXCALIDRAW_ASSET_PATH', '/draw/');
    vi.stubGlobal('FontFace', class {
      constructor(family: string, source: string) { construct(family, source); }
    });
    await import('../local-assets.js');
    expect(window.EXCALIDRAW_ASSET_PATH).toBe('/draw/');
    const local = 'url(/draw/fonts/Virgil/Virgil-Regular.woff2) format("woff2")';
    const remote = 'url(https://esm.sh/@excalidraw/excalidraw/dist/prod/fonts/Virgil/Virgil-Regular.woff2) format("woff2")';
    new window.FontFace('Virgil', `${local}, ${remote}`);
    expect(construct).toHaveBeenCalledExactlyOnceWith('Virgil', local);
  } finally {
    vi.unstubAllGlobals();
    await rm(publicDir, { recursive: true, force: true });
  }
});
