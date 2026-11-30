/** Expand historical shorthand without approving an exception or guessing its coverage axis. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ledgerPath = 'development/coverage-exceptions.md';

function exceptionKind({ reason }) {
  if (reason === 'barrel' || reason === 'type-only') return reason;
  if (/^sort tie-breakers?(?: \(unique ids\))?$/.test(reason)) return 'sort-tie-breaker';
  if (reason === '?? process.platform default (host OS)') return 'other-os';
  throw new Error(`Exception kind needs review: ${reason}`);
}

function lineLocations({ text }) {
  if (text === undefined) return null;
  return text.split(',').map(range => {
    const match = /^(\d+)(?:-(\d+))?$/.exec(range);
    if (!match) throw new Error('Exception paths or line ranges need review');
    const start = Number(match[1]); const end = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(end) || start < 1 || end < start) {
      throw new Error('Exception paths or line ranges need review');
    }
    return [start, end];
  });
}

function expandBraces({ path }) {
  const match = /^([^{}]*)\{([^{}]+)\}([^{}]*)$/.exec(path);
  if (!match) return [path];
  return match[2].split(',').map(member => `${match[1]}${member}${match[3]}`);
}

function repositoryPath({ path }) {
  const relative = path.startsWith('packages/') ? path : `packages/${path}`;
  const valid = /^packages\/[a-z0-9-]+\/[\w./-]+\.(?:[cm]?[jt]s|[jt]sx)$/.test(relative);
  if (!valid || relative.split('/').some(part => ['', '.', '..'].includes(part))) {
    throw new Error('Exception paths or line ranges need review');
  }
  return relative;
}

function exceptionPaths({ text }) {
  // Only the chat row uses a space in place of /src/. Unknown shorthand stays unresolved.
  const expanded = text.replace(/^chat react\//, 'chat/src/react/');
  return expanded.split(/,\s+(?=[a-z.])/).flatMap(token => {
    const match = /^(.*?)(?::([\d,-]+))?$/.exec(token);
    const legacyLines = lineLocations({ text: match[2] });
    return expandBraces({ path: match[1] }).map(path => ({ path: repositoryPath({ path }), legacyLines }));
  });
}

function exceptionEntries({ cells, evidence }) {
  if (cells.length !== 4) throw new Error('Exception row must have four table cells');
  const kind = exceptionKind({ reason: cells[2] });
  // Expand a row atomically: one malformed path must not hide behind its valid siblings.
  return exceptionPaths({ text: cells[0] }).map(file => ({ ...file, kind, reason: cells[2],
    detail: cells[3], evidence }));
}

export function normalizeExceptionLedger({ text, path }) {
  const entries = []; const issues = [];
  for (const [index, quote] of text.split('\n').entries()) {
    const cells = quote.split('|').map(cell => cell.trim());
    if (!cells.includes('EXCEPTION')) continue;
    const evidence = { path, line: index + 1, quote };
    try {
      if (cells[1] !== 'EXCEPTION') throw new Error('Exception row must put its kind in the second cell');
      entries.push(...exceptionEntries({ cells, evidence }));
    } catch (error) { issues.push({ reason: error.message, evidence }); }
  }
  if (!entries.length && !issues.length) issues.push({ reason: 'No EXCEPTION rows found; review ledger completeness',
    evidence: { path, line: null, quote: null } });
  return { path, entries, issues };
}

export function readExceptionLedger({ root }) {
  const path = join(root, ledgerPath);
  let reason = `Exception ledger is missing: ${ledgerPath}`;
  if (existsSync(path)) {
    try { return normalizeExceptionLedger({ text: readFileSync(path, 'utf8'), path: ledgerPath }); }
    catch { reason = `Exception ledger could not be read: ${ledgerPath}`; }
  }
  return { path: ledgerPath, entries: [], issues: [{ reason,
    evidence: { path: ledgerPath, line: null, quote: null } }] };
}
