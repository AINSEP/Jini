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

function missingModule({ code, message }, _optional = {}) {
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return {};
  const raw = /^Cannot find (?:package|module) '([^']+)'/u.exec(message)?.[1] ?? '';
  const prefix = process.cwd() + '/node_modules/';
  const local = raw.startsWith(prefix) ? './' + raw.slice(prefix.length) : raw;
  const publicName = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w.@-]+)*$/u;
  const relative = /^\.{1,2}(?:\/[\w.@-]+)+$/u;
  const specifier = local.length <= 200 && (publicName.test(local) || relative.test(local)) ? local : undefined;
  // Absolute paths, package-internal missing files and blocked subpaths aren't absent peers.
  const peer = specifier && publicName.test(raw) ? /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(raw)?.[0] : undefined;
  return { specifier, peer };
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
    const { peer, specifier: missing } = missingModule({ code, message: error?.message ?? '' });
    return { subpath, code, specifier: missing, mode: requireMode ? 'require' : 'import',
      peer, present: peer !== undefined && existsSync(join('node_modules', peer, 'package.json')) };
  }
}

const { name, entries } = JSON.parse(readFileSync('probe-input.json', 'utf8'));
const failures = [];
for (const { subpath, require, asset } of entries) {
  // Leave the active export available if a module exits or the probe times out before writing its report.
  writeFileSync('probe-active.txt', subpath);
  for (const requireMode of require ? [false, true] : [false]) {
    const result = await checkImport({ subpath, specifier: name + subpath.slice(1), requireMode, asset });
    if (result) failures.push(result);
  }
}
// Only a completed report counts. A module calling process.exit cannot turn a partial probe green.
writeFileSync('probe-result.json', JSON.stringify(failures));
process.exit(0);
