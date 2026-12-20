import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { copyExcalidrawFonts } from '../fonts.js';

it('copies real Excalidraw webfonts into the configured public asset directory', async () => {
  const publicDir = await mkdtemp(join(tmpdir(), 'canvas-fonts-'));
  try {
    const directory = await copyExcalidrawFonts({ publicDir, assetDirectory: 'draw' });
    const entry = createRequire(import.meta.url).resolve('@excalidraw/excalidraw');
    const name = 'Virgil/Virgil-Regular.woff2';
    expect(directory).toBe(join(publicDir, 'draw', 'fonts'));
    expect(await readFile(join(directory, name))).toEqual(await readFile(join(dirname(entry), 'fonts', name)));
  } finally {
    await rm(publicDir, { recursive: true, force: true });
  }
});
