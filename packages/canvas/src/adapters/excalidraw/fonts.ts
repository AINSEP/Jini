import { cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

/** Copy the installed Excalidraw fonts into a directory served by the host. */
export async function copyExcalidrawFonts({ publicDir, assetDirectory = 'excalidraw' }: {
  publicDir: string;
  assetDirectory?: string;
}): Promise<string> {
  const destination = resolve(publicDir, assetDirectory, 'fonts');
  const source = resolveFontSource();
  try {
    await mkdir(dirname(destination), { recursive: true });
    await cp(source, destination, { recursive: true });
  } catch {
    throw Object.assign(new Error('Could not copy the canvas fonts. Check that the host asset directory is writable.'), {
      code: 'EXCALIDRAW_FONT_COPY_FAILED',
    });
  }
  return destination;
}

function resolveFontSource(): string {
  try {
    const entry = createRequire(import.meta.url).resolve('@excalidraw/excalidraw');
    return join(dirname(entry), 'fonts');
  } catch {
    throw Object.assign(new Error('Install the canvas drawing dependency before copying its fonts.'), {
      code: 'EXCALIDRAW_FONTS_MISSING_PEER',
    });
  }
}
