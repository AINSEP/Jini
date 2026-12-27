import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** @typedef {{ name: string, bytes: number }} BuiltFile */
/** @typedef {{ measure: string, bytes: number, limit: number, over: boolean }} WeightRow */

/** Collect local JS and CSS linked by the first page, including module preloads.
 * @param {{ html: string, assetsPrefix?: string }} required */
export function firstLoadNames({ html, assetsPrefix = '/assets/' }) {
  const names = new Set();
  for (const tag of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const url = tag[0].match(/\s(?:src|href)\s*=\s*(["'])(.*?)\1/i)?.[2];
    const pathname = url?.split(/[?#]/, 1)[0];
    // Public asset URLs may be root-relative, based at a subpath, or relative to index.html.
    if (!pathname?.startsWith(assetsPrefix)) continue;
    const name = pathname.slice(assetsPrefix.length);
    if (/\.(?:js|mjs|css)$/.test(name)) names.add(name);
  }
  return [...names];
}

/** @param {{ files: readonly BuiltFile[], firstLoad: readonly string[], limits: Record<string, number> }} required
 * @returns {WeightRow[]} */
export function weighApp({ files, firstLoad, limits }) {
  const sizes = new Map(files.map(file => [file.name, file.bytes]));
  const missing = firstLoad.filter(name => !sizes.has(name));
  // An empty or incomplete list is usually a changed build layout and would undercount the budget.
  if (!firstLoad.length || missing.length) throw new Error('First-load files not found: ' + (missing.join(', ') || 'none named'));
  const scripts = files.filter(file => /\.(?:js|mjs)$/.test(file.name));
  const measured = {
    firstLoadBytes: firstLoad.reduce((total, name) => total + sizes.get(name), 0),
    largestScriptBytes: scripts.reduce((largest, file) => Math.max(largest, file.bytes), 0),
    allScriptBytes: scripts.reduce((total, file) => total + file.bytes, 0),
  };
  const unknown = Object.keys(limits).filter(name => !Object.hasOwn(measured, name));
  // A misspelled budget must fail instead of leaving an unchecked metric.
  if (unknown.length) throw new Error('Unknown limits: ' + unknown.join(', '));
  return Object.entries(measured).map(([measure, bytes]) => {
    const limit = limits[measure];
    // JSON numbers can be fractional or overflow to Infinity, neither of which is a byte budget.
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('No valid byte limit for ' + measure);
    return { measure, bytes, limit, over: bytes > limit };
  });
}

/** @param {number} bytes */
const megabytes = bytes => (bytes / 1e6).toFixed(2) + ' MB';

/** @param {{ rows: readonly WeightRow[] }} required */
export function weightTable({ rows }) {
  return ['| Download measure | Size | Limit | Result |', '|---|---|---|---|',
    ...rows.map(row => '| ' + [row.measure, megabytes(row.bytes), megabytes(row.limit), row.over ? 'OVER' : 'ok'].join(' | ') + ' |'),
  ].join('\n');
}

/** @param {string} assets @returns {BuiltFile[]} */
function builtFiles(assets) {
  return readdirSync(assets, { recursive: true, withFileTypes: true })
    // Budgets describe files emitted by the build. Directories and symlinks carry no asset bytes.
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = join(entry.parentPath, entry.name);
      return { name: file.slice(assets.length + 1).replaceAll('\\', '/'), bytes: statSync(file).size };
    });
}

/** @param {string[]} args */
function main([dist, limitsFile, assetsPrefix = '/assets/', ...extra]) {
  // Explicit paths let each consumer own its build location and limits.
  if (!dist || !limitsFile || extra.length) throw new Error('Usage: node scripts/app-weight.mjs <build-dir> <limits.json> [asset-url-prefix]');
  const { limits, assetsDirectory = 'assets' } = JSON.parse(readFileSync(limitsFile, 'utf8'));
  const rows = weighApp({
    files: builtFiles(resolve(dist, assetsDirectory)),
    limits,
    firstLoad: firstLoadNames({ html: readFileSync(join(dist, 'index.html'), 'utf8'), assetsPrefix }),
  });
  const table = weightTable({ rows });
  console.log(table);
  // The workflow supplies this file only when it wants a Markdown step summary.
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table + '\n');
  if (rows.some(row => row.over)) {
    console.error('Download budget exceeded. Defer code or content until it is needed. Document any justified limit increase in the pull request.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
