import { existsSync, readFileSync, lstatSync, readdirSync, realpathSync, mkdirSync, cpSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Stats } from 'node:fs';
import type { PackagingFilesystemPort } from './ports.js';

/** lstat kind: symlinks and special files are 'other'. */
function entryKind(info: Stats): 'file' | 'directory' | 'other' {
  if (info.isFile()) return 'file';
  return info.isDirectory() ? 'directory' : 'other';
}

/** Explicit Node filesystem adapter. No effects occur until a port method is called. */
export function createNodePackagingFilesystem(_required: Record<string, never>, _optional: Record<string, never> = {}): PackagingFilesystemPort {
  return {
    exists: ({ path }) => existsSync(path), read: ({ path }) => readFileSync(path),
    stat: ({ path }) => { const info = lstatSync(path); return { kind: entryKind(info), mtimeMs: info.mtimeMs, diskBytes: info.blocks * 512 }; },
    entries: ({ path }) => readdirSync(path), realpath: ({ path }) => realpathSync(path),
    copy: ({ from, to }, optional = {}) => {
      const source = realpathSync(from);
      const destination = path.resolve(to);
      if (destination === source || destination.startsWith(source + path.sep) || source.startsWith(destination + path.sep)) throw new Error('staging source and destination must be disjoint');
      mkdirSync(path.dirname(destination), { recursive: true });
      cpSync(source, destination, { recursive: true, dereference: true, filter: full => full === source || (!(optional.dropNestedModules && path.basename(full) === 'node_modules') && !optional.exclude?.({ path: full, directory: statSync(full).isDirectory() })) });
    },
    remove: ({ path }) => rmSync(path, { recursive: true, force: true }),
  };
}
