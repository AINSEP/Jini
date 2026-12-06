import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { coverageProfile, main, mergeCoverage, requireCoverageMap, summarizeCoverageProfiles } from '../coverage-report.mjs';

function fixture({ shards }) {
  const locations = [35, 39].map(column => ({ start: { line: 1, column }, end: { line: 1, column: column + 1 } }));
  const loc = { start: locations[0].start, end: locations[1].end };
  const inputs = shards.map(({ path, hits }, id) => ({
    packageDir: 'packages/chat',
    coverage: { [path]: { path, statementMap: {}, fnMap: {}, s: {}, f: {},
      branchMap: { [id]: { type: 'cond-expr', line: 1, loc, locations } }, b: { [id]: hits } } },
  }));
  return mergeCoverage({ inputs });
}

function write({ root, file, source }) {
  const destination = join(root, file);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, source);
}

it('fails the denominator when a runtime source was never instrumented, but excludes tests and type-only files', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'jini-profile-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const tested = 'packages/chat/src/react/active.ts';
  const omitted = 'packages/chat/src/react/omitted.ts';
  for (const file of [tested, omitted, 'packages/chat/src/react/__tests__/active.ts']) {
    write({ root, file, source: 'export const value = 1;' });
  }
  write({ root, file: 'packages/chat/src/react/types.ts', source: 'export interface Options { enabled: boolean }' });
  const profile = coverageProfile({ id: 'chat-react' });
  const [report] = summarizeCoverageProfiles({ root, profiles: [profile],
    merged: fixture({ shards: [{ path: tested, hits: [1, 0] }] }), changed: [omitted] });
  expect(report).toEqual({
    id: 'chat-react', files: [{ path: tested, covered: 1, total: 2 }],
    missing: [omitted], branches: { covered: 1, total: 2 },
    changed: { covered: 0, total: 0, files: [], missing: [omitted] },
  });
});

it('uses merged branch hit counts and requires a nonempty coverage artifact', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'jini-profile-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = 'packages/chat/src/server/route.ts';
  const artifact = join(root, 'coverage-final.json');
  write({ root, file, source: 'export const answer = Date.now() ? 1 : 0;' });
  const profile = coverageProfile({ id: 'chat-server' });
  // Neither runner sees both arms. The report must combine hits without doubling the denominator.
  const merged = fixture({ shards: [
    { path: `/runner-a/${file}`, hits: [1, 0] },
    { path: `/runner-b/${file}`, hits: [0, 1] },
  ] });
  const [report] = summarizeCoverageProfiles({ root, profiles: [profile], merged, changed: [file] });
  expect(report.branches).toEqual({ covered: 2, total: 2 });
  expect(report.changed).toEqual({ covered: 2, total: 2, files: [file], missing: [] });
  expect(() => requireCoverageMap({ file: artifact })).toThrow('Missing coverage artifact');
  writeFileSync(artifact, '{}');
  expect(() => requireCoverageMap({ file: artifact })).toThrow('Empty coverage artifact');
});

it('reads both packages from the coverage profiles directory and reports all denominators', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'jini-profile-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const ids = ['chat-react', 'chat-server', 'observability-opentelemetry', 'observability-sentry', 'ai-trace-langfuse', 'analytics-posthog'];
  const maps = new Map();
  for (const id of ids) {
    const { packageDir, scope } = coverageProfile({ id });
    const path = `${packageDir}/${scope}/entry.ts`;
    write({ root, file: path, source: 'export const answer = Date.now() ? 1 : 0;' });
    const coverage = fixture({ shards: [{ path, hits: [1, 0] }] }).toJSON();
    maps.set(packageDir, { ...maps.get(packageDir), ...coverage });
  }
  for (const [packageDir, coverage] of maps) {
    write({ root, file: `${packageDir}/coverage/profiles/coverage-final.json`, source: JSON.stringify(coverage) });
  }
  const output = join(root, 'out');
  expect(main({ argv: ['profiles', output], root })).toBe(0);
  const reports = JSON.parse(readFileSync(join(output, 'coverage-profile-denominators.json'), 'utf8'));
  expect(reports.map(({ id, branches, missing }) => ({ id, branches, missing })))
    .toEqual(ids.map(id => ({ id, branches: { covered: 1, total: 2 }, missing: [] })));
});
