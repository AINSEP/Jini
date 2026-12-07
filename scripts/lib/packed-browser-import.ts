import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync, type Message } from 'esbuild';
import { safeProbeSpecifier } from './packed-install-diagnostics.js';
import type { ProbeFailure } from './packed-install-retry.js';

function unresolvedBrowserImport(
  { issue, consumer, subpath, entry }: { issue: Message; consumer: string; subpath: string; entry: string },
  _optional = {},
): ProbeFailure {
  // The bundler's text can include source and absolute paths. Only a validated import specifier crosses the diagnostic boundary.
  const raw = /^Could not resolve "([^"]+)"/u.exec(issue.text)?.[1];
  const specifier = safeProbeSpecifier({ value: raw });
  if (!specifier) return { subpath, code: 'BROWSER_BUNDLE_FAILED', specifier: entry, mode: 'browser' };
  if (issue.notes.some(note => note.text.includes('is not exported'))) {
    return { subpath, code: 'ERR_PACKAGE_PATH_NOT_EXPORTED', specifier, mode: 'browser' };
  }
  const peer = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
  return { subpath, code: 'ERR_MODULE_NOT_FOUND', specifier, mode: 'browser', ...(peer ? {
    peer, present: existsSync(join(consumer, 'node_modules', peer, 'package.json')),
  } : {}) };
}

/** Link an explicitly browser-only entry without running modules that access the DOM during evaluation. */
export function probePackedBrowserImport(
  { consumer, name, subpath }: { consumer: string; name: string; subpath: string }, _optional = {},
): ProbeFailure[] {
  const entry = name + subpath.slice(1);
  try {
    buildSync({
      absWorkingDir: consumer, stdin: { contents: `export * from ${JSON.stringify(entry)};`, resolveDir: consumer },
      bundle: true, format: 'esm', platform: 'browser', conditions: ['production'], nodePaths: [],
      // Align dependency branches that check NODE_ENV with the selected export condition.
      define: { 'process.env.NODE_ENV': '"production"' },
      write: false, outdir: 'browser-probe', logLevel: 'silent', treeShaking: false,
      loader: { '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.png': 'file', '.svg': 'file' },
    });
    return [];
  } catch (err) {
    if (!(err instanceof Error) || !('errors' in err) || !Array.isArray(err.errors) || !err.errors.length) throw err;
    return (err.errors as Message[]).map(issue => unresolvedBrowserImport({ issue, consumer, subpath, entry }));
  }
}
