/** A review queue, never a coverage exemption filter. Artifact provenance remains unverified. */
export { normalizeExceptionLedger, readExceptionLedger } from './coverage-exception-ledger.mjs';

const axes = ['lines', 'branches', 'functions'];

function uncoveredLines({ coverage }) {
  return Object.entries(coverage.getLineCoverage()).filter(([, hits]) => hits === 0)
    .map(([line]) => ({ line: Number(line) })).sort((a, b) => a.line - b.line);
}

function uncoveredBranches({ coverage }) {
  return Object.entries(coverage.data.b).flatMap(([id, hits]) => hits.flatMap((hit, arm) => {
    if (hit !== 0) return [];
    const branch = coverage.data.branchMap[id];
    return [{ id, arm, location: branch.locations[arm] ?? branch.loc }];
  }));
}

function uncoveredFunctions({ coverage }) {
  return Object.entries(coverage.data.f).filter(([, hits]) => hits === 0).map(([id]) => {
    const fn = coverage.data.fnMap[id];
    return { id, name: fn.name, location: fn.decl };
  });
}

function axisCoverage({ axis, coverage, sourceStatus }) {
  const unknown = { total: null, covered: null, uncovered: [] };
  if (sourceStatus === 'held') return { state: 'held', ...unknown };
  if (!coverage) return { state: 'unmeasured', ...unknown };
  const summary = coverage.toSummary().toJSON()[axis];
  if (summary.total === 0) return { state: 'no-locations', ...unknown };
  const gaps = { lines: uncoveredLines, branches: uncoveredBranches, functions: uncoveredFunctions };
  return { state: 'observed', total: summary.total, covered: summary.covered,
    uncovered: gaps[axis]({ coverage }) };
}

export function createExceptionReview({ ledger, merged, census, revision }) {
  const sources = new Map(census.packages.flatMap(pkg => pkg.files.map(file => [file.path, file.status])));
  const measured = new Set(merged.files());
  const records = ledger.entries.flatMap(entry => {
    const sourceStatus = sources.get(entry.path) ?? 'outside-census';
    const coverage = measured.has(entry.path) ? merged.fileCoverageFor(entry.path) : null;
    // Every axis is a review task. A legacy line citation does not identify branch arms or functions.
    return axes.map(axis => ({ ...entry, axis, status: 'pending-review', sourceStatus,
      coverage: axisCoverage({ axis, coverage, sourceStatus }) }));
  });
  return { version: 1, revision, provenance: 'unverified', ledger: ledger.path, records, issues: ledger.issues };
}

export function exceptionReviewWarnings({ review }) {
  return [
    ...(review.records.length ? [`${review.records.length} exception file/axis records need review; no exceptions applied; see coverage-exception-review.md.`] : []),
    ...review.issues.map(issue => `${issue.reason}; see coverage-exception-review.md.`),
  ];
}

function cell({ value }) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('|', '&#124;').replaceAll('\r', ' ').replaceAll('\n', ' ');
}

function citation({ evidence }) {
  return evidence.line === null ? evidence.path : `${evidence.path}:${evidence.line}`;
}

function reviewRow({ record }) {
  const { coverage } = record;
  const measured = coverage.state === 'observed' ? `${coverage.covered}/${coverage.total}` : coverage.state;
  return [record.path, record.axis, record.status, record.kind, `${record.reason}; ${record.detail}`,
    record.legacyLines === null ? 'whole file (legacy)' : JSON.stringify(record.legacyLines),
    record.sourceStatus, measured, JSON.stringify(coverage.uncovered), citation({ evidence: record.evidence })]
    .map(value => cell({ value })).join(' | ');
}

export function renderExceptionReview({ review }) {
  return ['# Coverage exception review queue', '', `Revision label: ${cell({ value: review.revision })}`, '',
    'No exceptions are applied to coverage totals. Every file/axis record is pending review.',
    'Kinds and reasons are historical claims, not verified permissions to exclude source.',
    'All three axes are listed for review; this does not claim the old exception applies to all three.',
    'Legacy line ranges are citations only; whole-file claims have no precise legacy locations.',
    'Uncovered locations are observed from the supplied maps; branch IDs and arm indexes distinguish same-line gaps.',
    'Artifact provenance is unverified. The revision label does not prove the maps match this checkout.',
    'Missing maps, zero-location axes, held files and paths outside the source census require review.', '',
    'path | axis | status | claimed kind | reason; detail | legacy lines | source status | observed covered/total | uncovered locations | ledger evidence',
    '---|---|---|---|---|---|---|---|---|---',
    ...review.records.map(record => reviewRow({ record })), '', 'Unresolved ledger rows:', '',
    ...review.issues.map(issue => `- ${cell({ value: citation({ evidence: issue.evidence }) })}: ${cell({ value: issue.reason })}; ${cell({ value: issue.evidence.quote ?? 'No row could be read' })}`), '',
  ].join('\n');
}
