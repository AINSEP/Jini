import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { normalizeExceptionLedger, createExceptionReview, renderExceptionReview } from '../coverage-exception-review.mjs';
import { mergeCoverage } from '../coverage-report.mjs';

const ledgerPath = 'development/coverage-exceptions.md';
const axes = ['lines', 'branches', 'functions'];

function ledger({ rows }: { rows: string[] }) {
  return normalizeExceptionLedger({ text: ['path:line | kind | reason | proposed change',
    '---|---|---|---', ...rows].join('\n'), path: ledgerPath });
}

function coverage({ path, empty = false }: { path: string; empty?: boolean }) {
  const location = { start: { line: 6, column: 2 }, end: { line: 6, column: 12 } };
  return { path, statementMap: empty ? {} : { 7: location }, s: empty ? {} : { 7: 0 },
    fnMap: empty ? {} : { 8: { name: 'compare', decl: location, loc: location } }, f: empty ? {} : { 8: 0 },
    branchMap: empty ? {} : { 9: { type: 'if', line: 6, loc: location, locations: [location, location] } },
    b: empty ? {} : { 9: [0, 0] } };
}

function census({ files }: { files: { path: string; status: string }[] }) {
  return { packages: [{ files }] };
}

it('expands every legacy exception into exact package paths while preserving its citation', () => {
  const text = readFileSync(new URL('../../development/coverage-exceptions.md', import.meta.url), 'utf8');
  const result = normalizeExceptionLedger({ text, path: ledgerPath });
  expect(result.issues).toEqual([]);
  expect(result.entries.map(entry => entry.path).sort()).toEqual([
    'packages/admin/src/screens/media/rules.ts',
    'packages/agent-plugins/src/admin-surfaces/plugin-state.ts',
    'packages/chat/src/react/features/bridged-chat/index.ts',
    'packages/chat/src/react/features/conversation-chat-pane/index.ts',
    'packages/chat/src/react/features/conversations/index.ts',
    'packages/cms/src/posts/sql/index.ts', 'packages/cms/src/react/media/index.ts',
    'packages/db/src/events/index.ts', 'packages/db/src/gated-mutations/index.ts',
    'packages/db/src/settings/index.ts', 'packages/db/src/site/repo.memory.ts',
    'packages/db/src/transfer/schema-catalog.ts', 'packages/db/src/verified-origin/index.ts',
    'packages/integrations/src/api-connections/hosted-mcp/index.ts', 'packages/integrations/src/secrets/index.ts',
    'packages/mcp/src/federation/hosted/store-ports.ts', 'packages/platform/src/process.ts',
    'packages/platform/src/retention/index.ts', 'packages/plugins/src/host/tools/contract.ts',
    'packages/user-management/src/members/repo.memory.ts', 'packages/user-management/src/newsletter/repo.memory.ts',
  ].sort());
  for (const entry of result.entries) {
    expect(entry.evidence.path).toBe(ledgerPath);
    expect(text.split('\n')[entry.evidence.line - 1]).toBe(entry.evidence.quote);
  }
  expect(result.entries.find(entry => entry.path === 'packages/admin/src/screens/media/rules.ts'))
    .toMatchObject({ kind: 'sort-tie-breaker', legacyLines: [[264, 265]], reason: 'sort tie-breaker (unique ids)' });
  expect(result.entries.find(entry => entry.path === 'packages/platform/src/process.ts')?.kind).toBe('other-os');
});

it('retains unrecognized exception rows for review and keeps bug and refactor rows out of exemptions', () => {
  const result = ledger({ rows: [
    'core/src/a.ts | BUG | barrel | open', 'core/src/b.ts | REFACTOR | barrel | remove guard',
    'core/src/c.ts | EXCEPTION | startup convenience |',
    'core/src/{a,b}/index.ts, ../outside.ts | EXCEPTION | barrel |',
    'core/src/d.ts | EXCEPTION | barrel | unexpected | extra column',
  ] });
  expect(result.entries).toEqual([]);
  expect(result.issues.map(issue => [issue.evidence.line, issue.reason])).toEqual([
    [5, 'Exception kind needs review: startup convenience'],
    [6, 'Exception paths or line ranges need review'],
    [7, 'Exception row must have four table cells'],
  ]);
  expect(result.issues[1]?.evidence.quote).toBe('core/src/{a,b}/index.ts, ../outside.ts | EXCEPTION | barrel |');
});

it('records uncovered lines, individual branch arms and named functions without inferring axes from old line numbers', () => {
  const normalized = ledger({ rows: ['core/src/compare.ts:99 | EXCEPTION | sort tie-breaker | ids are unique'] });
  const merged = mergeCoverage({ inputs: [{ packageDir: 'packages/core', coverage: {
    file: coverage({ path: 'src/compare.ts' }),
  } }] });
  const before = JSON.stringify(merged.toJSON());
  const result = createExceptionReview({ ledger: normalized, merged, revision: 'cloud-label',
    census: census({ files: [{ path: 'packages/core/src/compare.ts', status: 'observed' }] }) });
  expect(result.records.map(record => record.axis)).toEqual(axes);
  for (const record of result.records) {
    expect(record).toMatchObject({ path: 'packages/core/src/compare.ts', legacyLines: [[99, 99]],
      status: 'pending-review', sourceStatus: 'observed', kind: 'sort-tie-breaker',
      reason: 'sort tie-breaker', detail: 'ids are unique' });
    expect(record.coverage).toMatchObject({ state: 'observed', covered: 0 });
    expect(record.evidence).toEqual(normalized.entries[0]?.evidence);
  }
  const location = { start: { line: 6, column: 2 }, end: { line: 6, column: 12 } };
  expect(result.records[0]?.coverage).toEqual({ state: 'observed', total: 1, covered: 0, uncovered: [{ line: 6 }] });
  expect(result.records[1]?.coverage).toEqual({ state: 'observed', total: 2, covered: 0, uncovered: [
    { id: '9', arm: 0, location }, { id: '9', arm: 1, location },
  ] });
  expect(result.records[2]?.coverage).toEqual({ state: 'observed', total: 1, covered: 0,
    uncovered: [{ id: '8', name: 'compare', location }] });
  expect(result.revision).toBe('cloud-label');
  expect(result.provenance).toBe('unverified');
  expect(JSON.stringify(merged.toJSON())).toBe(before);
});

it('keeps missing, empty, held and outside-census evidence distinct on every axis', () => {
  const normalized = ledger({ rows: [
    'core/src/missing.ts | EXCEPTION | barrel |', 'core/src/empty.ts | EXCEPTION | type-only |',
    'core/src/deleted.ts | EXCEPTION | barrel |', 'commerce/src/index.ts | EXCEPTION | barrel |',
  ] });
  const merged = mergeCoverage({ inputs: [
    { packageDir: 'packages/core', coverage: { empty: coverage({ path: 'src/empty.ts', empty: true }),
      deleted: coverage({ path: 'src/deleted.ts' }) } },
    { packageDir: 'packages/commerce', coverage: { held: coverage({ path: 'src/index.ts' }) } },
  ] });
  const files = [{ path: 'packages/core/src/missing.ts', status: 'unmeasured' },
    { path: 'packages/core/src/empty.ts', status: 'empty-map' },
    { path: 'packages/commerce/src/index.ts', status: 'held' }];
  const result = createExceptionReview({ ledger: normalized, merged, census: census({ files }), revision: 'test' });
  expect(result.records).toHaveLength(12);
  for (const axis of axes) {
    const records = result.records.filter(record => record.axis === axis);
    expect(records.map(record => [record.sourceStatus, record.coverage.state])).toEqual([
      ['unmeasured', 'unmeasured'], ['empty-map', 'no-locations'],
      ['outside-census', 'observed'], ['held', 'held'],
    ]);
    for (const index of [0, 1, 3]) expect(records[index]?.coverage)
      .toEqual({ state: index === 0 ? 'unmeasured' : index === 1 ? 'no-locations' : 'held',
        total: null, covered: null, uncovered: [] });
  }
});

it('leaves fully measured axes pending review and escapes legacy text in the artifact table', () => {
  const normalized = ledger({ rows: ['core/src/value.ts | EXCEPTION | barrel | <old> &#124; new'] });
  const data = coverage({ path: 'src/value.ts' });
  data.s = { 7: 1 }; data.b = { 9: [1, 1] }; data.f = { 8: 1 };
  const merged = mergeCoverage({ inputs: [{ packageDir: 'packages/core', coverage: { file: data } }] });
  const result = createExceptionReview({ ledger: normalized, merged, revision: 'label|only',
    census: census({ files: [{ path: 'packages/core/src/value.ts', status: 'observed' }] }) });
  expect(result.records.map(record => record.status)).toEqual(['pending-review', 'pending-review', 'pending-review']);
  expect(result.records.map(record => record.coverage.uncovered)).toEqual([[], [], []]);
  const rendered = renderExceptionReview({ review: result });
  expect(rendered).toContain('Revision label: label&#124;only');
  expect(rendered).toContain('&lt;old&gt; &amp;#124; new');
  expect(rendered).toContain('packages/core/src/value.ts | lines | pending-review');
  expect(rendered).toContain('development/coverage-exceptions.md:3');
  expect(rendered).toContain('No exceptions are applied to coverage totals');
});

it('renders unresolved citations even when no paths could be normalized', () => {
  const normalized = ledger({ rows: ['core/src/a.ts | EXCEPTION | unsupported | needs a decision'] });
  const result = createExceptionReview({ ledger: normalized, merged: mergeCoverage({ inputs: [] }),
    census: census({ files: [] }), revision: 'test' });
  expect(result.records).toEqual([]);
  expect(result.issues).toEqual(normalized.issues);
  const rendered = renderExceptionReview({ review: result });
  expect(rendered).toContain('Exception kind needs review: unsupported');
  expect(rendered).toContain('development/coverage-exceptions.md:3');
});
