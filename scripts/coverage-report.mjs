/** Cloud-only measurement: keep existing Vitest exclusions and gates, and expose incomplete runs. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const groups = [
  ['agent-runtime', 'core'], ['daemon', 'platform'], ['chat', 'user-management'],
  ['devops', 'integrations'], ['agent-plugins', 'desktop-host'], ['db', 'http-kit', 'mcp'],
  ['agentic', 'observability', 'diagnostics', 'cli'],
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
  const localRequire = createRequire(import.meta.url);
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

function readShardStatus({ statusFile, id, warnings }) {
  try {
    const status = JSON.parse(readFileSync(statusFile, 'utf8'));
    // A status file from the wrong shard cannot certify this artifact.
    if (status?.id === id) return status;
    warnings.push(`${id}: mismatched shard status`);
  } catch (error) {
    warnings.push(`${id}: ${error.code === 'ENOENT' ? 'missing' : 'unreadable'} shard status`);
  }
  return { id, testOutcome: 'unknown', buildOutcome: 'unknown' };
}

function readPackageCoverage({ coverageFile, packageDir, id, warnings }) {
  try {
    const coverage = JSON.parse(readFileSync(coverageFile, 'utf8'));
    // A crashed suite can leave an empty JSON file even when the artifact uploaded.
    if (coverage && typeof coverage === 'object' && !Array.isArray(coverage) && Object.keys(coverage).length) {
      return { packageDir, coverage };
    }
    warnings.push(`${id}: empty or invalid coverage for ${packageDir}`);
  } catch (error) {
    warnings.push(`${id}: ${error.code === 'ENOENT' ? 'no' : 'unreadable'} coverage for ${packageDir}`);
  }
  return undefined;
}

function shardSucceeded({ testOutcome, buildOutcome }) {
  return testOutcome === 'success' && buildOutcome === 'success';
}

function completeReport({ statuses, warnings }) {
  return warnings.length === 0 && statuses.every(shardSucceeded);
}

/** Missing artifacts remain explicit: zero observed files must never read as a complete green run. */
export function readShardInputs({ input, expected }) {
  const inputs = []; const statuses = []; const warnings = [];
  for (const shard of expected) {
    const artifact = join(input, `coverage-shard-${shard.id}`);
    const statusFile = join(artifact, 'coverage-shard-status.json');
    statuses.push(readShardStatus({ statusFile, id: shard.id, warnings }));
    for (const packageDir of shard.packages) {
      const coverageFile = join(artifact, packageDir, 'coverage/coverage-final.json');
      const result = readPackageCoverage({ coverageFile, packageDir, id: shard.id, warnings });
      if (result) inputs.push(result);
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
    completeReport({ statuses, warnings }) ? 'All expected coverage maps and successful shard outcomes received.' : '**PARTIAL REPORT: coverage or successful shard outcomes are missing; see details below.**', '',
    `Files at 100/100/100: **${rows.filter(row => row.complete).length}/${rows.length}**`,
    `Files below 99% on any axis: **${rows.filter(row => row.below99).length}**`, '',
    "Measured with `vitest run --coverage --coverage.all --coverage.include='src/**'`; package configurations and thresholds unchanged.",
    'packages/commerce deferred, matching development/coverage-full-2026-11-28.md.',
    'All-source coverage includes never-loaded files subject to each package’s existing exclusions.',
    'Only files present in coverage maps enter the totals; missing coverage is listed below.', '',
    ...warnings.map(warning => `- ${warning}`),
    ...statuses.filter(status => !shardSucceeded(status))
      .map(status => `- ${status.id}: tests ${status.testOutcome}; build ${status.buildOutcome}`), '',
  ].join('\n');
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
export function writeReport({ root, input, output, revision }, { summaryFile } = {}) {
  const expected = coverageMatrix({ root }).include;
  const { inputs, statuses, warnings } = readShardInputs({ input, expected });
  const merged = mergeCoverage({ inputs });
  if (!merged.files().length) warnings.push('NO COVERAGE DATA: totals are empty, not evidence of full coverage.');
  const rendered = renderReports({ merged, statuses, warnings, revision });
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'coverage-report.md'), rendered.full);
  writeFileSync(join(output, 'coverage-report-summary.md'), rendered.summary);
  if (summaryFile) appendFileSync(summaryFile, rendered.summary);
  return completeReport({ statuses, warnings });
}

export function main({ argv, root }) {
  if (argv[0] === 'matrix') {
    process.stdout.write(`matrix=${JSON.stringify(coverageMatrix({ root }))}\n`);
    return 0;
  }
  if (argv[0] !== 'report') throw new Error('Usage: coverage-report.mjs matrix | report [input] [output]');
  const complete = writeReport({ root, input: resolve(argv[1] ?? 'coverage-shards'), output: resolve(argv[2] ?? 'coverage-output'),
    revision: `${process.env.GITHUB_SHA ?? 'local'} (${process.env.GITHUB_REF_NAME ?? 'local'})` },
  { summaryFile: process.env.GITHUB_STEP_SUMMARY });
  // The workflow still uploads the diagnostic report after this step fails.
  if (!complete) console.error('Coverage is incomplete. See the report for missing or failed shards.');
  return complete ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main({ argv: process.argv.slice(2), root: resolve(dirname(fileURLToPath(import.meta.url)), '..') });
}
