import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isThemeImagePath } from '../images.js';
import type { AppearanceStore } from './storage.js';

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

async function statIfPresent(path: string) {
  return lstat(path).catch(error => {
    if (!isMissing(error)) throw error;
    return undefined;
  });
}

function storageSegments(key: string): string[] {
  if (key === 'appearance.json' || /^appearance\.damaged-[0-9a-f]{64}\.json(?![\s\S])/u.test(key)) return [key];
  const segments = key.split('/');
  const [folder, theme, name] = segments as [string, string, string];
  const validTheme = /^custom-[\w-]{1,40}(?![\s\S])/u.test(theme);
  const font = folder === 'appearance-fonts' && /^\d+\.woff2(?![\s\S])/u.test(name);
  const image = folder === 'appearance-images' && !/\s/u.test(name) && isThemeImagePath('images/' + name);
  if (segments.length !== 3 || !validTheme || (!font && !image)) throw new Error('The appearance storage key is invalid.');
  return segments;
}

async function filePath(root: string, key: string, create: boolean): Promise<string | undefined> {
  const segments = storageSegments(key);
  const [folder, id, file] = segments;
  // Old installations keep separate asset trees. New themes have one directory for both.
  if (id && file && await statIfPresent(join(root, 'appearance-' + id))) {
    return ordinaryPath(root, ['appearance-' + id, folder!.slice('appearance-'.length), file], create);
  }
  return ordinaryPath(root, segments, create);
}

async function ordinaryPath(root: string, segments: string[], create: boolean): Promise<string | undefined> {
  const filename = segments.pop()!;
  let parent = root;
  for (const name of segments) {
    parent = join(parent, name);
    if (create) {
      await mkdir(parent, { mode: 0o700 }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      });
    }
    const stat = await statIfPresent(parent);
    if (!stat) return undefined;
    if (!stat.isDirectory()) throw new Error('Appearance storage requires an ordinary directory.');
  }
  const path = join(parent, filename);
  const stat = await statIfPresent(path);
  if (stat && !stat.isFile()) throw new Error('Appearance storage requires an ordinary file.');
  return path;
}

async function readFile(path: string): Promise<Uint8Array | undefined> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (!isMissing(error)) throw error;
    return undefined;
  });
  if (!handle) return undefined;
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Appearance storage requires an ordinary file.');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  // Stage beside the destination so replacement stays atomic on the same filesystem.
  const temporary = await mkdtemp(join(dirname(path), '.appearance-'));
  try {
    const pending = join(temporary, 'value');
    await writeFile(pending, bytes, { flag: 'wx', mode: 0o600 });
    await rename(pending, path);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

const folders = ['appearance-fonts', 'appearance-images'];

async function hasThemeFiles(root: string, id: string): Promise<boolean> {
  storageSegments('appearance-fonts/' + id + '/0.woff2');
  if (await statIfPresent(join(root, 'appearance-' + id))) return true;
  for (const folder of folders) {
    const parent = join(root, folder);
    const stat = await statIfPresent(parent);
    if (!stat) continue;
    if (!stat.isDirectory()) throw new Error('Appearance storage requires an ordinary directory.');
    if (await statIfPresent(join(parent, id))) return true;
  }
  return false;
}

// One directory rename publishes every font and image. Settings make the group visible last.
async function publishTheme(root: string, id: string, write: (stage: Pick<AppearanceStore, 'write'>) => Promise<void>) {
  const directory = await mkdtemp(join(root, '.appearance-'));
  const target = join(root, 'appearance-' + id);
  try {
    await write({
      async write(key, bytes) {
        const [folder, theme, file] = storageSegments(key);
        if (theme !== id || !file) throw new Error('Expected an asset for this theme.');
        const path = await ordinaryPath(directory, [folder!.slice('appearance-'.length), file], true);
        if (!path) throw new Error('The staging directory changed during the write.');
        await writeFile(path, bytes, { mode: 0o600 });
      },
    });
    if (await hasThemeFiles(root, id)) throw new Error('The theme folder already exists.');
    await rename(directory, target);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return async () => {
    await rm(target, { recursive: true, force: true });
  };
}

/** Open the appearance settings and asset layout in an existing private, host-owned directory. */
export async function createAppearanceFileStore({ directory }: { readonly directory: string }): Promise<AppearanceStore> {
  const requested = resolve(directory);
  if (!(await lstat(requested)).isDirectory()) throw new Error('Appearance storage requires an ordinary directory.');
  const root = await realpath(requested);
  return {
    hasThemeFiles: id => hasThemeFiles(root, id),
    publishTheme: (id, write) => publishTheme(root, id, write),
    async read(key) {
      const path = await filePath(root, key, false);
      return path === undefined ? undefined : readFile(path);
    },
    async write(key, bytes) {
      const path = await filePath(root, key, true);
      if (path === undefined) throw new Error('The appearance storage directory changed during the write.');
      await writeAtomic(path, bytes);
    },
    async remove(key) {
      const path = await filePath(root, key, false);
      if (path !== undefined) await rm(path, { force: true });
    },
  };
}
