/** Cloud-only measurement: keep existing Vitest exclusions and gates, and expose incomplete runs. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, globSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const localRequire = createRequire(import.meta.url);
const profiles = [
  { id: 'chat-react', packageDir: 'packages/chat', scope: 'src/react' },
  { id: 'chat-server', packageDir: 'packages/chat', scope: 'src/server' },
  ...['observability-opentelemetry', 'observability-sentry', 'ai-trace-langfuse', 'analytics-posthog']
    .map(id => ({ id, packageDir: 'packages/provider-plugins', scope: `src/${id}` })),
];
const sourceExt = '{js,jsx,mjs,cjs,ts,tsx,mts,cts}';
const nonRuntime = ['**/{__tests__,__mocks__,__fixtures__,test,tests,fixtures}/**', '**/*.{test,spec,typecheck,stories,story}.*', '**/*.d.{ts,mts,cts}'];

export function coverageProfile({ id }) {
  const profile = profiles.find(profile => profile.id === id);
  if (!profile) throw new Error(`Unknown coverage profile: ${id}`);
  return profile;
}

/** Match the instrumentation denominator without mistaking type-only files or bare barrels for lost branches. */
function hasExecutableStatements({ file, source }) {
  // Matrix planning runs before installation; only a report needs to inspect emitted code.
  const ts = localRequire('typescript');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext, removeComments: true },
  });
  const js = ts.createSourceFile('profile.mjs', outputText, ts.ScriptTarget.ESNext, false);
  return js.statements.some(node => !ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)
    && !(ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression)));
}

function expectedProfileSources({ root, packageDir, scope }) {
  return globSync(`${packageDir}/${scope}/**/*.${sourceExt}`, { cwd: root, exclude: nonRuntime })
    .map(file => file.replaceAll('\\', '/')).sort()
    .filter(file => hasExecutableStatements({ file, source: readFileSync(join(root, file), 'utf8') }));
}

const branchTotals = files => files.reduce((sum, file) => ({ covered: sum.covered + file.covered, total: sum.total + file.total }), { covered: 0, total: 0 });

/** Expose exact file and branch denominators, including omissions, both overall and for changed files. */
export function summarizeCoverageProfiles({ root, profiles, merged, changed = [] }) {
  const measured = new Set(merged.files());
  const changedPaths = new Set(changed);
  return profiles.map(({ id, packageDir, scope }) => {
    const expected = expectedProfileSources({ root, packageDir, scope });
    const missing = expected.filter(file => !measured.has(file));
    const files = [...measured].filter(file => file.startsWith(`${packageDir}/${scope}/`)).sort().map(path => {
      const { covered, total } = merged.fileCoverageFor(path).toSummary().toJSON().branches;
      return { path, covered, total };
    });
    const changedFiles = files.filter(file => changedPaths.has(file.path));
    return { id, files, missing, branches: branchTotals(files),
      changed: { ...branchTotals(changedFiles), files: changedFiles.map(file => file.path), missing: missing.filter(file => changedPaths.has(file)) } };
  });
}

export function requireCoverageMap({ file }) {
  if (!existsSync(file)) throw new Error(`Missing coverage artifact: ${file}`);
  const coverage = JSON.parse(readFileSync(file, 'utf8'));
  if (!coverage || Array.isArray(coverage) || typeof coverage !== 'object' || !Object.keys(coverage).length) {
    throw new Error(`Empty coverage artifact: ${file}`);
  }
  return coverage;
}

const groups = [
  ['agent-runtime', 'core'], ['daemon', 'platform'], ['chat', 'user-management'],
  ['devops', 'integrations'], ['agent-plugins', 'desktop-host'], ['db', 'http-kit', 'mcp'],
  ['agentic', 'diagnostics', 'cli'],
  ['provider-plugins', 'plugins', 'plugin-catalog', 'plugin-fixture-provider'],
  ['server', 'sidecar', 'node-adapters', 'integration-tests'],
  ['capability-providers', 'artifacts', 'memory', 'protocol', 'registry', 'sandbox'],
  ['analytics', 'cms/forms', 'cookie-consent', 'infra', 'search', 'ui-kit', 'vibecoding'],
];

/** Discover the workspace's package suites so a newly added package cannot silently escape the report. */
export function coverageMatrix({ root }) {
  const dirs = readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => `packages/${entry.name}`);
  // pnpm-workspace.yaml also admits this nested package; arbitrary vendored manifests are not workspaces.
  dirs.push('packages/cms/forms');
  const remaining = new Set(dirs.filter(dir => {
    const manifest = join(root, dir, 'package.json');
    if (!existsSync(manifest) || dir === 'packages/commerce') return false;
    return Boolean(JSON.parse(readFileSync(manifest, 'utf8')).scripts?.test);
  }).sort());
  const include = [];
  // These three suites dominate the source report; split their tests, then union their coverage maps.
  for (const name of ['admin', 'cms', 'ui']) {
    if (!remaining.delete(`packages/${name}`)) continue;
    for (let shard = 1; shard <= 4; shard++) {
      include.push({ id: `${name}-${shard}`, packages: [`packages/${name}`], partition: `${shard}/4` });
    }
  }
  for (const [index, names] of groups.entries()) {
    const packages = names.map(name => `packages/${name}`).filter(dir => remaining.delete(dir));
    if (packages.length) include.push({ id: `group-${index + 1}`, packages, partition: '' });
  }
  for (const dir of remaining) {
    include.push({ id: dir.replaceAll('/', '-'), packages: [dir], partition: '' });
  }
  return { include };
}

/** Artifact directories preserve package paths, while SF paths may come from different runner roots. */
function sourcePath({ path, packageDir }) {
  const portable = path.replaceAll('\\', '/');
  const marker = portable.indexOf('/packages/');
  if (marker >= 0) return portable.slice(marker + 1);
  if (portable.startsWith('packages/')) return posix.normalize(portable);
  return posix.normalize(posix.join(packageDir, portable));
}

/** Reuse the provider's locked Istanbul dependency rather than introducing a second coverage merger. */
export function mergeCoverage({ inputs }) {
  const providerRequire = createRequire(localRequire.resolve('@vitest/coverage-v8'));
  const { createCoverageMap } = providerRequire('istanbul-lib-coverage');
  const merged = createCoverageMap({});
  for (const { coverage, packageDir } of inputs) {
    for (const data of Object.values(coverage)) {
      const path = sourcePath({ path: data.path, packageDir });
      // Istanbul merges by source locations, not shard-local IDs; positive hits survive zero-hit shards.
      merged.addFileCoverage({ ...data, path });
    }
  }
  return merged;
}

/** Missing artifacts remain explicit: zero observed files must never read as a complete green run. */
export function readShardInputs({ input, expected }) {
  const inputs = []; const statuses = []; const warnings = [];
  for (const shard of expected) {
    const artifact = join(input, `coverage-shard-${shard.id}`);
    const statusFile = join(artifact, 'coverage-shard-status.json');
    let status = { id: shard.id, testOutcome: 'unknown', buildOutcome: 'unknown' };
    if (existsSync(statusFile)) {
      try { status = JSON.parse(readFileSync(statusFile, 'utf8')); }
      catch { warnings.push(`${shard.id}: unreadable shard status`); }
    }
    statuses.push(status);
    for (const packageDir of shard.packages) {
      const coverageFile = join(artifact, packageDir, 'coverage/coverage-final.json');
      if (!existsSync(coverageFile)) {
        warnings.push(`${shard.id}: no coverage for ${packageDir}`);
        continue;
      }
      try { inputs.push({ packageDir, coverage: JSON.parse(readFileSync(coverageFile, 'utf8')) }); }
      catch { warnings.push(`${shard.id}: unreadable coverage for ${packageDir}`); }
    }
  }
  return { inputs, statuses, warnings };
}

/** Compress consecutive uncovered lines exactly as in the full source report. */
export function lineRanges({ lines }) {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const ranges = [];
  for (let index = 0; index < sorted.length; index++) {
    const start = sorted[index]; let end = start;
    while (sorted[index + 1] === end + 1) end = sorted[++index];
    ranges.push(start === end ? `${start}` : `${start}-${end}`);
  }
  return ranges.join(',') || '-';
}

function percent({ total, covered }) {
  return total === 0 ? 100 : 100 * covered / total;
}

function markdownCell({ text }) {
  return text.replaceAll('|', '&#124;').replaceAll('\r', ' ').replaceAll('\n', ' ');
}

/** Preserve the uncovered function name and declaration line, rather than only a count. */
function uncoveredFunctions({ data }) {
  return Object.entries(data.f).filter(([, hits]) => hits === 0).map(([id]) => {
    const fn = data.fnMap[id];
    return { line: fn.decl.start.line, name: fn.name };
  }).sort((a, b) => a.line - b.line || a.name.localeCompare(b.name, 'en'))
    .map(fn => markdownCell({ text: `${fn.name}:${fn.line}` })).join(', ') || '-';
}

function coverageRow({ coverage }) {
  const summary = coverage.toSummary().toJSON();
  const axes = [summary.lines, summary.branches, summary.functions];
  const values = axes.map(axis => percent(axis));
  const lineHits = coverage.getLineCoverage();
  const lines = Object.keys(lineHits).filter(line => lineHits[line] === 0).map(Number);
  const data = coverage.data;
  const branches = Object.entries(data.b).filter(([, hits]) => hits.some(hit => hit === 0))
    .map(([id]) => data.branchMap[id].line ?? data.branchMap[id].loc.start.line);
  const uncovered = `L ${lineRanges({ lines })} / B ${lineRanges({ lines: branches })} / F ${uncoveredFunctions({ data })}`;
  return { path: coverage.path, values, complete: axes.every(axis => axis.covered === axis.total),
    below99: values.some(value => value < 99),
    text: `${markdownCell({ text: coverage.path })} | ${values.map(value => value.toFixed(1)).join(' | ')} | ${uncovered}` };
}

function table({ rows }) {
  return ['path | L% | B% | F% | uncovered (lines / branch lines / fns)',
    '---|---|---|---|---', ...rows.map(row => row.text)].join('\n');
}

function reportHeader({ rows, statuses, warnings, revision }) {
  const failed = statuses.filter(status => status.testOutcome === 'failure').length;
  const unfinished = statuses.filter(status => !['success', 'failure'].includes(status.testOutcome)).length;
  return ['# Jini full per-file coverage', '', `Revision: ${revision}`, '',
    `**${failed} shards had failing tests** (nonzero test commands, including coverage threshold failures or timeouts).`,
    `Shards with tests not completed: **${unfinished}/${statuses.length}**.`, '',
    warnings.length || unfinished ? '**PARTIAL REPORT: coverage or shard outcomes are missing; see details below.**' : 'All expected coverage maps and shard outcomes received.', '',
    `Files at 100/100/100: **${rows.filter(row => row.complete).length}/${rows.length}**`,
    `Files below 99% on any axis: **${rows.filter(row => row.below99).length}**`, '',
    "Measured with `vitest run --coverage --coverage.all --coverage.include='src/**'`; package configurations and thresholds unchanged.",
    'packages/commerce deferred, matching development/coverage-full-2026-11-28.md.',
    'All-source coverage includes never-loaded files subject to each package’s existing exclusions.',
    'Only files present in coverage maps enter the totals; missing coverage is listed below.', '',
    ...warnings.map(warning => `- ${warning}`),
    ...statuses.filter(status => status.testOutcome !== 'success')
      .map(status => `- ${status.id}: tests ${status.testOutcome}; build ${status.buildOutcome}`), '',
  ].join('\n');
}

function changedSources({ root, base }) {
  if (!base) return [];
  if (!/^[0-9a-f]{40}$/i.test(base)) throw new Error('Coverage comparison requires an exact base SHA.');
  return execFileSync('git', ['diff', '--name-only', '--diff-filter=ACMR', '-z', base, 'HEAD', '--', 'packages/'],
    { cwd: root, encoding: 'utf8' }).split('\u0000').filter(Boolean);
}

function renderProfileDenominators({ reports, warnings }) {
  const lines = reports.flatMap(({ id, files, missing, branches, changed }) => [
    `## ${id}`, '', `Measured files: ${files.length}. Branch arms: ${branches.covered}/${branches.total}.`,
    `Changed-file branch arms: ${changed.covered}/${changed.total}. Missing changed files: ${changed.missing.length}.`, '',
    ...missing.map(file => `- Missing: ${file}`), '',
    '| File | Branch arms covered | Branch arms measured | Changed |', '|---|---:|---:|---|',
    ...files.map(file => `| ${markdownCell({ text: file.path })} | ${file.covered} | ${file.total} | ${changed.files.includes(file.path) ? 'yes' : ''} |`), '',
  ]);
  return ['# Coverage profile denominators', '', ...warnings.map(warning => `- ${warning}`), '', ...lines].join('\n');
}

function writeProfileDenominators({ root, output, merged, warnings, base }, { summaryFile } = {}) {
  const reports = summarizeCoverageProfiles({ root, profiles, merged, changed: changedSources({ root, base }) });
  const markdown = renderProfileDenominators({ reports, warnings });
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'coverage-profile-denominators.md'), markdown);
  writeFileSync(join(output, 'coverage-profile-denominators.json'), `${JSON.stringify(reports, null, 2)}\n`);
  if (summaryFile) {
    const totals = reports.map(report => `- ${report.id} — ${report.files.length} files, ${report.branches.covered}/${report.branches.total} branch arms, ${report.missing.length} missing`);
    appendFileSync(summaryFile, ['\n## Coverage profiles', ...warnings.map(warning => `- ${warning}`), ...totals, ''].join('\n'));
  }
  return warnings.length > 0 || reports.some(report => !report.files.length || report.missing.length);
}

function writeRequiredProfiles({ root, output, base }, { summaryFile } = {}) {
  const warnings = [];
  const inputs = [];
  for (const packageDir of new Set(profiles.map(profile => profile.packageDir))) {
    const file = join(root, packageDir, 'coverage/profiles/coverage-final.json');
    if (!existsSync(file)) {
      warnings.push(`Missing coverage artifact for ${packageDir}`);
      continue;
    }
    inputs.push({ packageDir, coverage: requireCoverageMap({ file }) });
  }
  return writeProfileDenominators({ root, output, merged: mergeCoverage({ inputs }), warnings, base }, { summaryFile });
}

/** Use exact counts for filtering; a displayed 100.0 can still contain a small uncovered gap. */
export function renderReports({ merged, statuses, warnings, revision }) {
  const rows = merged.files().sort().map(path => coverageRow({ coverage: merged.fileCoverageFor(path) }));
  const gaps = rows.filter(row => !row.complete);
  const header = reportHeader({ rows, statuses, warnings, revision });
  const worst = [...gaps].sort((a, b) => Math.min(...a.values) - Math.min(...b.values)
    || a.values.reduce((sum, value) => sum + value, 0) - b.values.reduce((sum, value) => sum + value, 0)
    || a.path.localeCompare(b.path, 'en')).slice(0, 40);
  return { full: `${header}\n${table({ rows: gaps })}\n`,
    summary: `${header}\nWorst 40 files (lowest L/B/F first, then lowest sum, then path):\n\n${table({ rows: worst })}\n` };
}

/** Report generation is independent of the test exit codes and never reruns or adjusts a coverage gate. */
export function writeReport({ root, input, output, revision }, { summaryFile, base } = {}) {
  const expected = coverageMatrix({ root }).include;
  const { inputs, statuses, warnings } = readShardInputs({ input, expected });
  const merged = mergeCoverage({ inputs });
  if (!merged.files().length) warnings.push('NO COVERAGE DATA: totals are empty, not evidence of full coverage.');
  const rendered = renderReports({ merged, statuses, warnings, revision });
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'coverage-report.md'), rendered.full);
  writeFileSync(join(output, 'coverage-report-summary.md'), rendered.summary);
  if (summaryFile) appendFileSync(summaryFile, rendered.summary);
  if (profiles.some(profile => existsSync(join(root, profile.packageDir, profile.scope)))) {
    writeProfileDenominators({ root, output, merged, warnings, base }, { summaryFile });
  }
}

export function main({ argv, root }, { base, summaryFile } = {}) {
  if (argv[0] === 'matrix') {
    process.stdout.write(`matrix=${JSON.stringify(coverageMatrix({ root }))}\n`);
    return;
  }
  if (argv[0] === 'profiles') return writeRequiredProfiles({ root, output: resolve(argv[1] ?? 'coverage-output'), base }, { summaryFile }) ? 1 : 0;
  if (argv[0] !== 'report') throw new Error('Usage: coverage-report.mjs matrix | profiles [output] | report [input] [output]');
  writeReport({ root, input: resolve(argv[1] ?? 'coverage-shards'), output: resolve(argv[2] ?? 'coverage-output'),
    revision: `${process.env.GITHUB_SHA ?? 'local'} (${process.env.GITHUB_REF_NAME ?? 'local'})` },
  { summaryFile, base });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main({ argv: process.argv.slice(2), root: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    { base: process.env.COVERAGE_BASE_SHA, summaryFile: process.env.GITHUB_STEP_SUMMARY }) ?? 0;
}
