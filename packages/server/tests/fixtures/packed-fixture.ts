import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Offline packed imports use plain Node in a disposable directory, never workspace symlinks. */
export { fixture, pack, packages, copyPackage, copyRuntimeTree, run } from '../../../../scripts/testing/packed-fixture.js';

/** The prebuilt archive must replace the copied checkout, not mask an omitted published file. */
export function unpackExternalArchive(
  { dir, name, archive }: { dir: string; name: string; archive: string },
  _optional = {},
): void {
  const destination = join(dir, 'node_modules', '@jini-ai', name);
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  execFileSync('tar', ['-xzf', archive, '-C', destination, '--strip-components', '1']);
}
