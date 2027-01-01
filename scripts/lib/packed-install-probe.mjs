import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { name, entries, blocked = [] } = JSON.parse(readFileSync('probe-input.json', 'utf8'));
const electronAssets = new Set(entries.filter(entry => entry.electron).map(entry => name + entry.subpath.slice(1)));
// Native views are resolved to prove the export map, but never imported: their Flow/JSX graph is
// for Metro, and Node has neither the transforms nor the host runtime.
const nativeAssets = new Set(entries.filter(entry => entry.native).map(entry => name + entry.subpath.slice(1)));
const failingResolutions = new WeakMap();

function resolveConditions({ specifier }) {
  if (electronAssets.has(specifier)) return ['electron'];
  if (nativeAssets.has(specifier)) return ['react-native'];
  // Browser bundlers resolve styles under production conditions. Leave JavaScript resolution unchanged.
  return specifier.endsWith('.css') ? ['browser', 'production'] : [];
}

function resolvePackedImport({ specifier, context, nextResolve }) {
  const extra = resolveConditions({ specifier });
  const options = extra.length ? { ...context, conditions: [...context.conditions, ...extra] } : context;
  try { return nextResolve(specifier, options); }
  catch (error) {
    if (error instanceof Error) failingResolutions.set(error, specifier);
    throw error;
  }
}

function checkAssetFile({ url }) {
  const path = fileURLToPath(url);
  if (!statSync(path).isFile()) throw Object.assign(new Error('The asset export is not a file'), { code: 'EISDIR' });
}

// A bundler loads styles imported by JavaScript. Keep Node's normal resolver, check that
// the packed stylesheet exists, and supply an inert module in place of CSS evaluation.
registerHooks({
  resolve(specifier, context, nextResolve) {
    return resolvePackedImport({ specifier, context, nextResolve });
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || extname(new URL(url).pathname) !== '.css') return nextLoad(url, context);
    checkAssetFile({ url });
    return { format: 'module', source: 'export default undefined;', shortCircuit: true };
  },
});

const publicName = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w.@-]+)*$/u;

function packageName({ specifier }) {
  if (!publicName.test(specifier)) return undefined;
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
}

function publicMissingSpecifier({ raw }) {
  const prefix = process.cwd() + '/node_modules/';
  const local = raw.startsWith(prefix) ? './' + raw.slice(prefix.length) : raw;
  const relative = /^\.{1,2}(?:\/[\w.@-]+)+$/u;
  return local.length <= 200 && (publicName.test(local) || relative.test(local)) ? local : undefined;
}

function missingModule({ code, message }) {
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return {};
  const raw = /^Cannot find (?:package|module) '([^']+)'/u.exec(message)?.[1] ?? '';
  const specifier = publicMissingSpecifier({ raw });
  // Absolute paths, package-internal missing files and blocked subpaths aren't absent peers.
  return { specifier, peer: specifier ? packageName({ specifier: raw }) : undefined };
}

// Optional adapters can wrap the resolution error with setup guidance. Only a block
// issued by this probe can identify a deliberately withheld peer through a wrapper.
const withheld = new WeakSet();

function blockUnadmittedPeers({ name, blocked }) {
  const peers = new Set(blocked);
  const owner = pathToFileURL(join(process.cwd(), 'node_modules', name) + '/').href;
  // A sibling can install a framework as its own required peer. That must not hide an undeclared use by this package.
  registerHooks({ resolve(specifier, context, nextResolve) {
    const peer = packageName({ specifier });
    if (!peers.has(peer) || !context.parentURL?.startsWith(owner)) return nextResolve(specifier, context);
    const error = Object.assign(new Error(`Cannot find package '${specifier}'`), { code: 'ERR_MODULE_NOT_FOUND', blockedPeer: peer });
    withheld.add(error);
    throw error;
  } });
}

function checkAsset({ specifier }) {
  checkAssetFile({ url: import.meta.resolve(specifier) });
}

async function importEntry({ specifier }) {
  const url = import.meta.resolve(specifier);
  const extension = extname(new URL(url).pathname);
  if (extension === '.json') await import(specifier, { with: { type: 'json' } });
  else if (/^\.[cm]?js$/u.test(extension)) await import(specifier);
  else checkAssetFile({ url });
}

const requireExport = createRequire(import.meta.url);

function importCode({ error, asset }) {
  if (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/u.test(error.code)) return error.code;
  if (error instanceof SyntaxError) return 'SYNTAX_ERROR';
  if (error instanceof TypeError) return 'TYPE_ERROR';
  if (error instanceof ReferenceError) return 'REFERENCE_ERROR';
  return asset ? 'ASSET_CHECK_FAILED' : 'IMPORT_FAILED';
}

function failedSpecifier({ error, message, entry }) {
  // Link-time errors can cite the module even though its resolution succeeded.
  const referenced = /^The requested module '([^']+)' does not provide an export named /u.exec(message)?.[1];
  const attempted = failingResolutions.get(error) ?? referenced ?? '';
  return publicMissingSpecifier({ raw: attempted }) ?? entry;
}

function importFailure({ error, subpath, specifier: entry, requireMode, asset }) {
  const mode = asset ? 'asset' : requireMode ? 'require' : 'import';
  const code = importCode({ error, asset });
  if (code === 'ERR_MODULE_NOT_FOUND' && withheld.has(error.cause)) error = error.cause;
  const message = typeof error?.message === 'string' ? error.message : '';
  const { peer, specifier } = missingModule({ code, message });
  return { subpath, code, specifier: specifier ?? failedSpecifier({ error, message, entry }), mode, peer,
    present: peer !== undefined && error?.blockedPeer !== peer && existsSync(join('node_modules', peer, 'package.json')) };
}

async function checkImport({ specifier, subpath, requireMode, asset }) {
  try {
    if (asset) checkAsset({ specifier });
    else if (requireMode) requireExport(specifier);
    else await importEntry({ specifier });
    return null;
  } catch (error) {
    return importFailure({ error, subpath, specifier, requireMode, asset });
  }
}

blockUnadmittedPeers({ name, blocked });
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
