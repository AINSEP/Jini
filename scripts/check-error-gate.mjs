/**
 * Error gate, WARN mode (error-system step E0). Runs the error rules over production source and
 * compares the result with a checked-in debt list that may only shrink. In WARN mode a new or
 * worsened entry is printed and the exit code stays 0; step E11 turns a package to ERROR when its
 * debt rows reach 0 (`--strict` already does that for a local run).
 *
 * Rules: `catch-reads-error` (rule 1), `no-generic-failure-text` (rule 2) and
 * `failure-text-from-catalog` (rule 3). One precedence order: a sanctioned module is skipped by all
 * three; a pure-parse refusal satisfies rule 1 and rule 3's cause clause while rule 2 still reads its
 * words; everything else gets all three.
 *
 * Skipped by every rule: the sanctioned reporting modules (they are where a caught value ends up, and
 * guard their own failures), and standalone skill scripts, which run in a user's project with no
 * reporter and no core import (owner decision D9).
 *
 * Debt identity is file + rule; the value is a count, so moving lines never churns the list.
 * Usage: `node scripts/check-error-gate.mjs` (warn), `--strict` (exit 1 on a new or worsened entry),
 * `--list` (every entry with its lines), `--update` (rewrite the debt list; only for a shrink or the
 * first baseline), `--list --files a.ts,b.ts` (a job's own files, no ratchet).
 * A base-aware update also admits a new rule or the first typed-only findings.
 * Previous CI design:
 * CI also measures both revisions with the same scanner. Unreconciled findings are grandfathered
 * only if they are present at the exact base commit, and the proposed ledger may never grow.
 * The base comparison also runs the type-aware entry-point rules against both revisions.
 * CI now scans only the live revision and compares ledger totals to the base blob.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import catchReadsError from './eslint-rules/errors/catch-reads-error.mjs';
import failureTextFromCatalog from './eslint-rules/errors/failure-text-from-catalog.mjs';
import noGenericFailureText from './eslint-rules/errors/no-generic-failure-text.mjs';
import ambientTransport from './eslint-rules/errors/ambient-transport.mjs';
import detachedEntrypoint from './eslint-rules/errors/detached-entrypoint.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const debtFile = 'scripts/error-gate-debt.json';
const sourceGlob = 'packages/*/src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}';
const excludedFiles = [
  '**/{__tests__,__mocks__,__fixtures__,__measurements__,test,tests,fixtures}/**',
  '**/*.{test,spec,typecheck,stories,story}.*', '**/*.d.{ts,mts,cts}', '**/{generated,__generated__}/**', '**/*.{generated,gen}.*',
  '**/*.bundle.{js,mjs,cjs}', '**/testing.{ts,tsx}',
  // Outside the gate (D9): standalone skill scripts cannot import core.
  'packages/agent-runtime/src/skills/**/scripts/**',
];
/** Where a caught value is meant to end up; each guards its own failure path. */
export const sanctionedModules = [
  'packages/core/src/errors/reporter.ts', 'packages/core/src/errors/idioms.ts', 'packages/core/src/errors/catalog.ts',
  'packages/core/src/errors/incident-text.ts', 'packages/core/src/primitives/logger.ts', 'packages/core/src/model-facing-tool-errors.ts',
  'packages/agent-runtime/src/diagnostics.ts', 'packages/daemon/src/core/tool-audit.ts', 'packages/desktop-host/src/sidecar.ts',
  'packages/diagnostics/src/observability/report-error.ts', 'packages/plugins/src/host/provider-host.ts',
];
/** Reviewed synchronous helpers with no I/O; a call to one keeps a `try` a pure parse. Added by review. */
export const pureHelpers = [
  { name: 'addMoney', module: 'packages/commerce/src/money/money' },
  { name: 'fromBase64Url', module: 'packages/core/src/list-page' },
  { name: 'parseRequestUrl', module: 'packages/integrations/src/credentialed-http/credentialed-request' },
  { name: 'redactJsonResponseBody', module: 'packages/integrations/src/credentialed-http/response-redaction' },
];
const rules = { 'catch-reads-error': catchReadsError, 'no-generic-failure-text': noGenericFailureText,
  'failure-text-from-catalog': failureTextFromCatalog, 'ambient-transport': ambientTransport, 'detached-entrypoint': detachedEntrypoint };
const typedPackages = ['daemon', 'mcp', 'desktop-host', 'sidecar', 'chat', 'server'];
const typedRules = ['no-floating-promises', 'no-misused-promises'];
const ruleNames = [...Object.keys(rules), ...typedRules];
const typedOnlyRules = new Set(['detached-entrypoint', ...typedRules]);

/** @typedef {{ file: string, rule: string, value: number }} DebtRow */
/** @typedef {{ rows: DebtRow[], scan?: 'typed' }} Ledger */
/** @typedef {Ledger & { rules: readonly string[] }} BaseLedger */
/** @typedef {{ baseRules: readonly string[], baseScan?: 'typed', currentScan?: 'typed' }} LedgerComparison */
/** @typedef {{ prior: DebtRow, violation: DebtRow }} DebtChange */
/** @typedef {{ added: DebtRow[], worsened: DebtChange[], improved: DebtChange[], stale: DebtRow[] }} DebtComparison */

/** The ESLint flat config of the gate: only these rules, inline directives ignored. */
export function errorGateConfig(_required = {}, optional = {}) {
  const helpers = { pureHelpers: optional.pureHelpers ?? pureHelpers };
  const base = {
    files: ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { errors: { rules } },
    rules: { 'errors/catch-reads-error': ['error', helpers], 'errors/no-generic-failure-text': 'error',
      'errors/failure-text-from-catalog': ['error', helpers], 'errors/ambient-transport': 'error' },
  };
  if (!optional.typed) return [base];
  return [base, ...typedPackages.map(name => typedConfig({ name, root: optional.root ?? root }))];
}

function typedConfig({ name, root }) {
  return {
    files: [`packages/${name}/src/**/*.{ts,tsx,mts,cts}`],
    languageOptions: { parserOptions: { project: `packages/${name}/tsconfig.json`, tsconfigRootDir: root } },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: { '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }],
      '@typescript-eslint/no-misused-promises': 'error', 'errors/detached-entrypoint': 'error' },
  };
}

/** Every finding in production code, grouped by file + rule with a count and the lines.
 * @returns {Promise<Array<DebtRow & { lines: number[] }>>}
 */
export async function findErrorGateViolations(_required = {}, { files: only, root: scanRoot = root, typed = only === undefined } = {}) {
  const production = globSync(sourceGlob, { cwd: scanRoot, exclude: excludedFiles }).map(file => file.split(path.sep).join('/'))
    .filter(file => !sanctionedModules.includes(file));
  const files = only === undefined ? production : production.filter(file => only.includes(file));
  if (!files.length) throw new Error(only === undefined ? 'No production source files found for the error gate.' : `None of these is a production source file the gate covers: ${only.join(', ')}`);
  const eslint = new ESLint({ cwd: scanRoot, overrideConfigFile: true, allowInlineConfig: false, errorOnUnmatchedPattern: false,
    overrideConfig: errorGateConfig({}, { root: scanRoot, typed }) });
  return groupFindings({ results: await eslint.lintFiles(files), scanRoot });
}

function groupFindings({ results, scanRoot }) {
  const grouped = new Map();
  for (const result of results) {
    const file = path.relative(scanRoot, result.filePath).split(path.sep).join('/');
    for (const message of result.messages) {
      const rule = message.ruleId?.replace(/^(?:errors|@typescript-eslint)\//, '');
      if (!ruleNames.includes(rule)) throw new Error(`ESLint failed on ${file}:${message.line ?? '?'}: ${message.message}`);
      const key = `${file}\u0000${rule}`;
      const entry = grouped.get(key) ?? { file, rule, value: 0, lines: [] };
      entry.value += 1;
      entry.lines.push(message.line);
      grouped.set(key, entry);
    }
  }
  return [...grouped.values()].sort((a, b) => a.file.localeCompare(b.file, 'en') || a.rule.localeCompare(b.rule, 'en'));
}

/** Added / worsened / improved / stale entries of `current` relative to the allowed `debt`.
 * @param {{ debt: DebtRow[], current: DebtRow[] }} required
 * @param {{ ledger?: LedgerComparison }} [optional]
 * @returns {DebtComparison}
 */
export function compareErrorGateDebt({ debt, current }, { ledger } = {}) {
  const counted = ledger && countedRules({ debt, ledger });
  const [allowed, actual] = [debt, current].map(rows => indexDebt(counted ? totalsByRule({ rows, counted }) : rows));
  const result = { added: [], worsened: [], improved: [], stale: [] };
  for (const [identity, violation] of actual) {
    const prior = allowed.get(identity);
    if (!prior) result.added.push(violation);
    else if (violation.value > prior.value) result.worsened.push({ prior, violation });
    else if (violation.value < prior.value) result.improved.push({ prior, violation });
  }
  for (const [identity, violation] of allowed) if (!actual.has(identity)) result.stale.push(violation);
  return result;
}

const debtKey = item => `${item.file}\u0000${item.rule}`;
const indexDebt = list => new Map(list.map(item => [debtKey(item), item]));

function countedRules({ debt, ledger }) {
  // A rule absent from both the base scanner and its ledger is new. Admit its first baseline whole.
  const known = new Set([...ledger.baseRules, ...debt.map(row => row.rule)]);
  // An untyped base never measured typed-only rules. Admit them once, when the proposed ledger records a typed scan.
  if (ledger.baseScan !== 'typed' && ledger.currentScan === 'typed') {
    for (const rule of typedOnlyRules) known.delete(rule);
  }
  return known;
}

function totalsByRule({ rows, counted }) {
  const totals = new Map();
  for (const { rule, value } of rows) {
    if (counted.has(rule)) totals.set(rule, (totals.get(rule) ?? 0) + value);
  }
  return [...totals].map(([rule, value]) => ({ file: debtFile, rule, value }));
}

function readDebt({ text }) {
  const data = JSON.parse(text);
  const { scan, rows } = Array.isArray(data) ? { rows: data } : data ?? {};
  if (!Array.isArray(data) && scan !== 'typed') throw new Error('Invalid error gate debt scan marker.');
  if (!Array.isArray(rows) || rows.some(row => typeof row?.file !== 'string' || !ruleNames.includes(row.rule)
    || !Number.isSafeInteger(row.value) || row.value < 1) || indexDebt(rows).size !== rows.length) {
    throw new Error('Invalid or duplicate error gate debt rows.');
  }
  return { rows, scan };
}

function readBaseLedger({ baseRef, show }) {
  if (!/^[0-9a-f]{40}$/i.test(baseRef)) throw new Error('Supply an exact SHA for the error gate base.');
  const base = readDebt({ text: show(`${baseRef}:${debtFile}`) });
  const scanner = show(`${baseRef}:scripts/check-error-gate.mjs`);
  // Read the base rule declarations without executing the scanner or installing its dependencies.
  const custom = scanner.match(/^const rules\s*=\s*\{([^}]*)\}/m);
  if (!custom) throw new Error('Cannot locate error gate rule declarations in the base scanner.');
  const typed = scanner.match(/^const typedRules\s*=\s*\[([^\]]*)\]/m);
  const rules = [...`${custom[1]} ${typed?.[1] ?? ''}`.matchAll(/['"]([\w-]+)['"]/g)].map(match => match[1]);
  if (!rules.length) throw new Error('Cannot identify any registered rules in the base scanner.');
  return { ...base, rules };
}

/**
 * @param {{ debtPath: string, current: DebtRow[], scoped: boolean }} required
 * @param {{ base?: BaseLedger }} [optional]
 * @returns {0 | 1}
 */
export function updateErrorGateDebt({ debtPath, current, scoped }, { base } = {}) {
  if (scoped) {
    console.error('Cannot update the error gate debt list with --files; run a full scan.');
    return 1;
  }
  /** @type {Ledger} */
  const proposed = { scan: 'typed', rows: current };
  const comparison = compareUpdate({ base, debtPath, proposed });
  if (comparison && comparison.added.length + comparison.worsened.length) {
    console.error('Cannot update the error gate debt list with new or worsened entries.');
    return 1;
  }
  writeFileSync(debtPath, `${JSON.stringify(proposed, null, 2)}\n`);
  console.log(`Wrote ${current.length} entries to ${debtFile}.`);
  return 0;
}

function compareUpdate({ base, debtPath, proposed }) {
  if (base) return compareLedgerGrowth({ base, proposed });
  if (!existsSync(debtPath)) return undefined;
  const debt = readDebt({ text: readFileSync(debtPath, 'utf8') });
  return compareErrorGateDebt({ debt: debt.rows, current: proposed.rows });
}

function reportErrorGateDebt({ strict, comparison, stored, label }) {
  const { added, worsened, improved, stale } = comparison;
  for (const entry of added) console.log(`New: [${entry.rule}] ${entry.file} (${entry.value})`);
  for (const { prior, violation } of worsened) console.log(`Worse: [${violation.rule}] ${violation.file} (${prior.value} -> ${violation.value})`);
  const shrink = improved.length + stale.length;
  if (shrink) console.log(`${shrink} entries improved or are gone: run with --update to lower the debt list.`);
  const total = stored.reduce((sum, entry) => sum + entry.value, 0);
  const failing = added.length + worsened.length;
  console.log(failing ? `${label} (${strict ? 'strict' : 'WARN'}): ${failing} new or worse entries.`
    : `${label} passed: ${total} findings in ${stored.length} file/rule entries.`);
  return failing && strict ? 1 : 0;
}

const withoutLines = entries => entries.map(({ file, rule, value }) => ({ file, rule, value }));

/** Actual base evidence caps debt. An explicit ledger shrink can lower that cap further.
 * The committed base ledger now supplies the evidence, and the proposed ledger caps the live scan per file and rule.
 */
function compareLedgerGrowth({ base, proposed }) {
  // Do not let deleting a typed marker reopen the one-time admission on the next base.
  if (base.scan === 'typed' && proposed.scan !== 'typed') throw new Error('Cannot remove the typed error gate ledger marker.');
  return compareErrorGateDebt({ debt: base.rows, current: proposed.rows },
    { ledger: { baseRules: base.rules, baseScan: base.scan, currentScan: proposed.scan } });
}

function checkDebt({ strict, base, proposed, stored }) {
  const live = reportErrorGateDebt({ strict, stored,
    comparison: compareErrorGateDebt({ debt: proposed.rows, current: stored }), label: 'Error gate' });
  if (!base) return live;
  const ledger = reportErrorGateDebt({ strict: true, comparison: compareLedgerGrowth({ base, proposed }),
    stored: proposed.rows, label: 'Error gate ledger' });
  return Math.max(live, ledger);
}

async function main({ argv, show }, { baseRef } = {}) {
  const scoped = argv.includes('--files');
  const only = scoped ? argv[argv.indexOf('--files') + 1]?.split(',') : undefined;
  if (baseRef && (scoped || argv.includes('--list'))) throw new Error('Base comparison requires a full scan.');
  // A separate process releases TypeScript's project cache before scanning the other revision.
  // Only the live revision is scanned now, so there is no child scan or second project cache.
  const current = await findErrorGateViolations({}, { files: only });
  if (argv.includes('--list')) {
    for (const entry of current) console.log(`[${entry.rule}] ${entry.file} (${entry.value}; lines ${entry.lines.join(', ')})`);
    return 0;
  }
  const stored = withoutLines(current);
  const base = baseRef ? readBaseLedger({ baseRef, show }) : undefined;
  const debtPath = path.join(root, debtFile);
  if (argv.includes('--update')) return updateErrorGateDebt({ debtPath, current: stored, scoped }, { base });
  const proposed = readDebt({ text: readFileSync(debtPath, 'utf8') });
  return checkDebt({ strict: argv.includes('--strict'), base, proposed, stored });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const show = spec => execFileSync('git', ['show', spec], { cwd: root, encoding: 'utf8' });
  process.exitCode = await main({ argv: process.argv.slice(2), show }, { baseRef: process.env.ERROR_GATE_BASE_REF });
}
