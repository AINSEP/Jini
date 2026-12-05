import { execFileSync } from 'node:child_process';
import { copyFileSync, globSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { copyRuntimeTree, fixture, pack, packages, unpackExternalArchive } from './fixtures/packed-fixture.js';

function installContractArchives({ dir }: { dir: string }, { archiveDir }: { archiveDir?: string | undefined } = {}): void {
  for (const name of ['server', 'core', 'http-kit']) {
    if (archiveDir === undefined) { pack(dir, name); continue; }
    const archives = globSync(`jini-${name}-[0-9]*.tgz`, { cwd: archiveDir });
    const [archive] = archives;
    if (!archive || archives.length !== 1) throw new Error(`Expected exactly one packed archive for ${name}`);
    unpackExternalArchive({ dir, name, archive: join(archiveDir, archive) });
  }
}

it('preserves HTTP incident ownership in a packed preset and embedded host', ({ onTestFinished }) => {
  const dir = fixture('jini-packed-error-boundary-');
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'daemon', 'agent-runtime', 'http-kit', 'sidecar', 'db', 'chat', 'registry', 'oauth', 'platform', 'diagnostics', 'integrations']) {
    copyRuntimeTree(dir, `@jini-ai/${name}`, join(packages, name));
  }
  for (const name of ['express', 'better-sqlite3']) copyRuntimeTree(dir, name, join(packages, 'server/node_modules', name));
  installContractArchives({ dir }, { archiveDir: process.env.PACKED_BOUNDARY_ARCHIVES });
  const script = join(dir, 'packed-error-boundary.mjs');
  copyFileSync(new URL('./fixtures/packed-error-boundary.mjs', import.meta.url), script);
  const result = execFileSync(process.execPath, [script], { cwd: dir, encoding: 'utf8', timeout: 25_000 });
  expect(result.trim()).toBe('packed HTTP contract verified');
}, 150_000);
