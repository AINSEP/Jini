// Compact report without source text or diagnostic values (which can contain secrets).
import { createSonarReport } from './sonar-report.mjs';

function analysisNotice({ status, totals }) {
  if (totals.files === 0) return 'No source files analyzed; check the source scope before trusting totals.';
  if (status === 'incomplete') return 'Incomplete analysis; review ESLint diagnostics and errors before trusting totals.';
  if (totals.sonarFindings === 0) return 'No findings reported; type-dependent rules require type information (see docs/quality-tools.md).';
  return 'Syntax-only analysis; type-dependent rules require type information (see docs/quality-tools.md).';
}

// Keep ESLint's positional formatter interface; report helpers use required argument objects.
export default function sonarSummary(results, context = {}) {
  const report = createSonarReport({ results, cwd: context.cwd ?? process.cwd() });
  const { totals, rules } = report;
  return [
    `SonarJS: ${totals.files} files, ${totals.warnings} warnings, ${totals.errors} errors`,
    ...Object.entries(rules).map(([rule, count]) => `${rule}: ${count}`),
    `ESLint diagnostics: ${totals.toolingDiagnostics} (outside SonarJS rule totals).`,
    analysisNotice(report),
    'Report only. ESLint errors still fail the command; warning totals include tooling notices.',
    '',
  ].join('\n');
}
