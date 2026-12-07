import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync, type Message } from 'esbuild';
import { safeProbeSpecifier, type ProbeFailure } from './packed-install-diagnostics.js';

function peerName({ specifier }: { specifier: string }): string | undefined {
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
}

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
  const peer = peerName({ specifier });
  return { subpath, code: 'ERR_MODULE_NOT_FOUND', specifier, mode: 'browser', ...(peer ? {
    peer, present: existsSync(join(consumer, 'node_modules', peer, 'package.json')),
  } : {}) };
}

function blockedBrowserImports({ subpath, blocked, specifiers }: {
  subpath: string; blocked: ReadonlySet<string>; specifiers: readonly string[];
}): ProbeFailure[] {
  return [...new Set(specifiers)].flatMap(specifier => {
    const peer = peerName({ specifier });
    return peer && blocked.has(peer) ? [
      { subpath, code: 'ERR_MODULE_NOT_FOUND', specifier, peer, present: false, mode: 'browser' },
    ] : [];
  });
}

/** Link an explicitly browser-only entry without running modules that access the DOM during evaluation. */
export function probePackedBrowserImport(
  { consumer, name, subpath }: { consumer: string; name: string; subpath: string },
  { blocked = [] }: { blocked?: readonly string[] } = {},
): ProbeFailure[] {
  const entry = name + subpath.slice(1);
  try {
    const result = buildSync({
      absWorkingDir: consumer, stdin: { contents: `export * from ${JSON.stringify(entry)};`, resolveDir: consumer },
      bundle: true, format: 'esm', platform: 'browser', conditions: ['production'], nodePaths: [],
      // Do not resolve blocked peers even if npm hoisted them. A retained external import is a failed probe.
      external: [...blocked], metafile: true,
      // Align dependency branches that check NODE_ENV with the selected export condition.
      define: { 'process.env.NODE_ENV': '"production"' },
      write: false, outdir: 'browser-probe', logLevel: 'silent', treeShaking: false,
      loader: { '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.png': 'file', '.svg': 'file' },
    });
    const specifiers = Object.values(result.metafile.outputs)
      .flatMap(output => output.imports.filter(ref => ref.external).map(ref => ref.path));
    return blockedBrowserImports({ subpath, blocked: new Set(blocked), specifiers });
  } catch (err) {
    if (!(err instanceof Error) || !('errors' in err) || !Array.isArray(err.errors) || !err.errors.length) throw err;
    return (err.errors as Message[]).map(issue => unresolvedBrowserImport({ issue, consumer, subpath, entry }));
  }
}
