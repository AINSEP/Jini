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
 * CI also measures both revisions with the same scanner. Unreconciled findings are grandfathered
 * only if they are present at the exact base commit, and the proposed ledger may never grow.
 * The base comparison also runs the type-aware entry-point rules against both revisions.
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

/** Every finding in production code, grouped by file + rule with a count and the lines. */
export async function findErrorGateViolations(_required = {}, { files: only, root: scanRoot = root, typed = false } = {}) {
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

/** Added / worsened / improved / stale entries of `current` relative to the allowed `debt`. */
export function compareErrorGateDebt({ debt, current }, _optional = {}) {
  const allowed = indexDebt(debt);
  const actual = indexDebt(current);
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

/** Actual base evidence caps debt. An explicit ledger shrink can lower that cap further. */
export function reviewErrorGateDebt({ baseDebt, proposedDebt, baseFindings, current }) {
  const base = indexDebt(baseDebt);
  const proposed = indexDebt(proposedDebt);
  const allowed = baseFindings.flatMap(item => {
    const key = debtKey(item);
    const previous = base.get(key);
    const next = proposed.get(key);
    if (!previous || (next && next.value >= previous.value)) return [item];
    return next ? [{ file: item.file, rule: item.rule, value: Math.min(item.value, next.value) }] : [];
  });
  return { ledgerGrowth: compareErrorGateDebt({ debt: baseDebt, current: proposedDebt }),
    regressions: compareErrorGateDebt({ debt: allowed, current }) };
}

function readDebt({ text }) {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows) || rows.some(row => typeof row?.file !== 'string' || !ruleNames.includes(row.rule)
    || !Number.isSafeInteger(row.value) || row.value < 1) || indexDebt(rows).size !== rows.length) {
    throw new Error('Invalid or duplicate error gate debt rows.');
  }
  return rows;
}

function baseContext({ baseRef, baseRoot }) {
  if (!baseRoot || !/^[0-9a-f]{40}$/i.test(baseRef)) throw new Error('Supply an exact SHA and checkout for the error gate base.');
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: baseRoot, encoding: 'utf8' }).trim();
  if (sha !== baseRef) throw new Error('Error gate base checkout does not match the requested commit.');
  return { baseDebt: readDebt({ text: execFileSync('git', ['show', `HEAD:${debtFile}`], { cwd: baseRoot, encoding: 'utf8' }) }), baseRoot };
}

export function updateErrorGateDebt({ debtPath, current, scoped }, _optional = {}) {
  if (scoped) {
    console.error('Cannot update the error gate debt list with --files; run a full scan.');
    return 1;
  }
  if (existsSync(debtPath)) {
    const { added, worsened } = compareErrorGateDebt({ debt: JSON.parse(readFileSync(debtPath, 'utf8')), current });
    if (added.length || worsened.length) {
      console.error('Cannot update the error gate debt list with new or worsened entries.');
      return 1;
    }
  }
  writeFileSync(debtPath, `${JSON.stringify(current, null, 2)}\n`);
  console.log(`Wrote ${current.length} entries to ${debtFile}.`);
  return 0;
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

function compareWithBase({ base, stored, proposedDebt }) {
  const baseFindings = readDebt({ text: scanRevision({ checkout: base.baseRoot }) });
  const { ledgerGrowth, regressions } = reviewErrorGateDebt({ ...base, baseFindings, proposedDebt, current: stored });
  const ledgerStatus = reportErrorGateDebt({ strict: true, comparison: ledgerGrowth, stored: proposedDebt, label: 'Error gate ledger' });
  const liveStatus = reportErrorGateDebt({ strict: true, comparison: regressions, stored, label: 'Error gate against measured base' });
  return Math.max(ledgerStatus, liveStatus);
}

function scanRevision({ checkout }) {
  // A separate process releases TypeScript's project cache before scanning the other revision.
  return execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--scan-json', checkout],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
}

async function main(argv, { baseRef, baseRoot } = {}) {
  if (argv[0] === '--scan-json') {
    const entries = await findErrorGateViolations({}, { root: path.resolve(argv[1]), typed: true });
    process.stdout.write(JSON.stringify(withoutLines(entries)));
    return 0;
  }
  const only = argv.includes('--files') ? argv[argv.indexOf('--files') + 1]?.split(',') : undefined;
  if (baseRef && (only || argv.includes('--list') || argv.includes('--update'))) throw new Error('Base comparison requires a full scan.');
  const proposedDebt = () => readDebt({ text: readFileSync(path.join(root, debtFile), 'utf8') });
  if (baseRef) {
    const base = baseContext({ baseRef, baseRoot });
    const stored = readDebt({ text: scanRevision({ checkout: root }) });
    return compareWithBase({ base, stored, proposedDebt: proposedDebt() });
  }
  const current = await findErrorGateViolations({}, { files: only });
  if (argv.includes('--list')) {
    for (const entry of current) console.log(`[${entry.rule}] ${entry.file} (${entry.value}; lines ${entry.lines.join(', ')})`);
    return 0;
  }
  const stored = withoutLines(current);
  if (argv.includes('--update')) return updateErrorGateDebt({ debtPath: path.join(root, debtFile), current: stored, scoped: argv.includes('--files') });
  return reportErrorGateDebt({ strict: argv.includes('--strict'), stored,
    comparison: compareErrorGateDebt({ debt: proposedDebt(), current: stored }), label: 'Error gate' });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2), { baseRef: process.env.ERROR_GATE_BASE_REF, baseRoot: process.env.ERROR_GATE_BASE_ROOT });
}
