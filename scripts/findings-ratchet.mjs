/**
 * Fails a scan only on findings its committed baseline does not already hold.
 *
 *   node scripts/findings-ratchet.mjs <audit|knip|depcruise|sonar|gitleaks> <report.json> [--update|--report-only]
 *
 * `--report-only` lists new findings without failing; a report that cannot be read still fails.
 *
 * Keys carry no line numbers, so unrelated edits do not turn an old finding into a new one. Output
 * never includes a secret or a source line.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function expect(condition) {
  // A report of the wrong shape means the scanner did not run; reading it as "no findings" would pass.
  if (!condition) throw new Error('The report does not have the expected shape; the scan did not complete.');
}

/** Built plugin payloads sit in a folder named for the release, which would make every release's findings new. */
const unversioned = path => path.replace(/(\/plugins\/[^/]+\/)\d+\.\d+\.\d+[^/]*\//, '$1*/');

const readers = {
  audit(report) {
    expect(report?.advisories);
    return Object.values(report.advisories)
      .map(advisory => ({ key: `${advisory.github_advisory_id} ${advisory.module_name}` }));
  },
  knip(report) {
    expect(Array.isArray(report?.files) && Array.isArray(report.issues));
    const files = report.files.map(file => ({ key: `files ${file}` }));
    const issues = report.issues.flatMap(({ file, owners: _owners, ...kinds }) => Object.entries(kinds)
      .flatMap(([kind, value]) => (Array.isArray(value) ? value : Object.values(value ?? {}))
        .flat().map(item => ({ key: `${kind} ${file} ${item?.name ?? item}` }))));
    return [...files, ...issues];
  },
  depcruise(report) {
    expect(Array.isArray(report?.summary?.violations));
    return report.summary.violations.map(({ rule, from, to }) => ({ key: `${rule.name} ${from} -> ${to}` }));
  },
  sonar(report) {
    expect(Array.isArray(report) && report.length);
    return report.flatMap(({ filePath, messages }) => messages
      .map(message => ({ key: `${message.ruleId ?? '(parser)'} ${unversioned(relative(root, filePath))}` })));
  },
  gitleaks(report) {
    expect(Array.isArray(report));
    return report.map(leak => ({
      // The committed key names no location, so the public baseline is not a map to the matches.
      key: `${leak.RuleID} ${createHash('sha256').update(`${leak.File}\0${leak.Secret}`).digest('hex').slice(0, 16)}`,
      where: `${leak.File}:${leak.StartLine} commit ${leak.Commit}`,
    }));
  },
};

/** History repeats one secret across commits and merges, so gitleaks compares identity, not count. */
const countless = new Set(['gitleaks', 'audit']);

export function findings({ tool, report }) {
  const reader = readers[tool];
  if (!reader) throw new Error(`Unknown tool: ${tool}`);
  const counts = new Map();
  for (const { key, where } of reader(report)) {
    const entry = counts.get(key) ?? { count: 0, where };
    entry.count = countless.has(tool) ? 1 : entry.count + 1;
    counts.set(key, entry);
  }
  return counts;
}

export function compare({ current, baseline }) {
  const added = [...current].filter(([key, { count }]) => count > (baseline[key] ?? 0))
    .map(([key, { count, where }]) => ({ key, extra: count - (baseline[key] ?? 0), where }));
  const resolved = Object.keys(baseline).filter(key => (current.get(key)?.count ?? 0) < baseline[key]);
  return { added, resolved };
}

export function main([tool, reportPath, flag]) {
  const current = findings({ tool, report: JSON.parse(readFileSync(reportPath, 'utf8')) });
  const baselinePath = join(root, 'scripts/findings-baseline', `${tool}.json`);
  if (flag === '--update') {
    const sorted = [...current].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, { count }]) => [key, count]);
    writeFileSync(baselinePath, `${JSON.stringify(Object.fromEntries(sorted), null, 1)}\n`);
    return 0;
  }
  const { added, resolved } = compare({ current, baseline: JSON.parse(readFileSync(baselinePath, 'utf8')) });
  console.log(`${tool}: ${current.size} distinct findings, ${added.length} new, ${resolved.length} below baseline`);
  for (const { key, extra, where } of added) console.error(`NEW (${extra}) ${key}${where ? ` [${where}]` : ''}`);
  if (added.length && flag === '--report-only') {
    console.log(`::warning::${tool}: ${added.length} new finding(s), reported here and failed by the Nightly run`);
    return 0;
  }
  if (added.length) {
    console.error(`Fix them, or accept them with: node scripts/findings-ratchet.mjs ${tool} <report.json> --update`);
  }
  return added.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
