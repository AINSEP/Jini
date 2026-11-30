import { isAbsolute, relative, sep } from 'node:path';

function reportPath({ cwd, filePath }) {
  const path = relative(cwd, filePath);
  // Do not publish workstation paths when ESLint is handed a file outside this checkout.
  if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) return '[outside repository]';
  return path.split(sep).join('/');
}

function reportDiagnostic({ message, file }) {
  // ESLint messages, source and suggested fixes may contain credentials. Copy only location metadata.
  return {
    file,
    ruleId: message.ruleId ?? null,
    severity: message.severity,
    line: message.line ?? null,
    column: message.column ?? null,
    fatal: message.fatal === true,
  };
}

export function createSonarReport({ results, cwd }) {
  const counts = new Map();
  const diagnostics = [];
  const totals = { files: results.length, warnings: 0, errors: 0, sonarFindings: 0, toolingDiagnostics: 0 };
  for (const result of results) {
    totals.warnings += result.warningCount;
    totals.errors += result.errorCount;
    const file = reportPath({ cwd, filePath: result.filePath });
    for (const message of result.messages) {
      diagnostics.push(reportDiagnostic({ message, file }));
      if (message.ruleId?.startsWith('sonarjs/')) {
        totals.sonarFindings += 1;
        counts.set(message.ruleId, (counts.get(message.ruleId) ?? 0) + 1);
      } else {
        totals.toolingDiagnostics += 1;
      }
    }
  }
  return {
    schemaVersion: 1,
    analysis: 'syntax-only',
    status: totals.files === 0 || totals.errors > 0 || totals.toolingDiagnostics > 0 ? 'incomplete' : 'reported',
    totals,
    rules: Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b))),
    diagnostics,
  };
}
