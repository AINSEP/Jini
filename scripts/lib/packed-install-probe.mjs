import { accessSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// A bundler loads styles imported by JavaScript. Keep Node's normal resolver, check that
// the packed stylesheet exists, and supply an inert module in place of CSS evaluation.
registerHooks({ load(url, context, nextLoad) {
  if (!url.startsWith('file:') || extname(new URL(url).pathname) !== '.css') return nextLoad(url, context);
  accessSync(fileURLToPath(url));
  return { format: 'module', source: 'export default undefined;', shortCircuit: true };
} });

function missingPeer({ code, message }, _optional = {}) {
  const first = /^Cannot find package '([^']+)'/u.exec(message)?.[1];
  const second = /^Cannot find module '([^']+)'/u.exec(message)?.[1];
  const specifier = code === 'ERR_MODULE_NOT_FOUND' ? first : code === 'MODULE_NOT_FOUND' ? second : undefined;
  // Absolute paths, package-internal missing files and blocked subpaths aren't absent peers.
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier ?? '')?.[0];
}

async function importEntry({ specifier, asset }, _optional = {}) {
  const url = import.meta.resolve(specifier);
  if (asset) return accessSync(fileURLToPath(url));
  const extension = extname(new URL(url).pathname);
  if (extension === '.json') await import(specifier, { with: { type: 'json' } });
  else if (/^\.[cm]?js$/u.test(extension)) await import(specifier);
  else accessSync(fileURLToPath(url));
}

const requireExport = createRequire(import.meta.url);

async function checkImport({ specifier, subpath, requireMode, asset }, _optional = {}) {
  try {
    if (requireMode) requireExport(specifier);
    else await importEntry({ specifier, asset });
    return null;
  } catch (error) {
    const code = /^\w{1,80}$/u.test(error?.code ?? '') ? error.code : 'IMPORT_FAILED';
    const peer = missingPeer({ code, message: error?.message ?? '' });
    return { subpath, code, peer, present: peer !== undefined && existsSync(join('node_modules', peer, 'package.json')) };
  }
}

const { name, entries } = JSON.parse(readFileSync('probe-input.json', 'utf8'));
const failures = [];
for (const { subpath, require, asset } of entries) {
  for (const requireMode of require ? [false, true] : [false]) {
    const result = await checkImport({ subpath, specifier: name + subpath.slice(1), requireMode, asset });
    if (result) failures.push(result);
  }
}
// Only a completed report counts. A module calling process.exit cannot turn a partial probe green.
writeFileSync('probe-result.json', JSON.stringify(failures));
process.exit(0);
