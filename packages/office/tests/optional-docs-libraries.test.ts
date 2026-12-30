import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const nowhere = pathToFileURL(join(tmpdir(), 'jini-no-packages', 'entry.js')).href;
const libraries = ['linkedom', 'marked', 'sanitize-html', 'turndown'];

/** Import source entries in a fresh Node process that cannot see the hidden packages. */
function load(entries: string[], hidden: string[]) {
  const sources = entries.map((entry) => pathToFileURL(join(root, 'src', `${entry}.ts`)).href);
  const script = `
    import { registerHooks } from 'node:module';
    const hidden = ${JSON.stringify(hidden)};
    registerHooks({ resolve(specifier, context, nextResolve) {
      // Resolving from a directory with no node_modules gives Node's own missing-package error.
      const missing = hidden.some((name) => specifier === name || specifier.startsWith(name + '/'));
      return nextResolve(specifier, missing ? { ...context, parentURL: ${JSON.stringify(nowhere)} } : context);
    } });
    for (const source of ${JSON.stringify(sources)}) await import(source);
  `;
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: root, encoding: 'utf8' });
}

describe('optional document libraries', () => {
  it('are not needed by the other office entry points', () => {
    const result = load(['spreadsheets', 'slides', 'pdf', 'export', 'notes', 'stickies', 'storage'], libraries);
    expect(result.stderr).not.toMatch(/Cannot find/);
    expect(result.status).toBe(0);
  }, 60_000);

  it.each(libraries)('a document entry point without %s fails naming it', (name) => {
    for (const entry of ['docs', 'docs/docx', 'docs/print']) {
      // Hide one at a time, so the error can only be about this library.
      const result = load([entry], [name]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(new RegExp(`Cannot find (package|module) '[^']*${name}`));
    }
  }, 60_000);
});
