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
  } catch (cause) {
    throw new Error(`Could not copy Excalidraw fonts to ${destination} (EXCALIDRAW_FONT_COPY_FAILED).`, { cause });
  }
  return destination;
}

function resolveFontSource(): string {
  try {
    const entry = createRequire(import.meta.url).resolve('@excalidraw/excalidraw');
    return join(dirname(entry), 'fonts');
  } catch (cause) {
    throw new Error('Install @excalidraw/excalidraw before copying its fonts (EXCALIDRAW_FONTS_MISSING_PEER).', { cause });
  }
}
