import { resolve } from 'node:path';
import type { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import sonarSummary from '../../development/quality/sonar-formatter.mjs';
import sonarTriage from '../../development/quality/sonar-triage-formatter.mjs';

const cwd = resolve('/workspace/jini');
const warning: Linter.LintMessage = {
  ruleId: 'sonarjs/no-identical-expressions', severity: 1, line: 3, column: 9,
  message: 'credential=private-diagnostic',
  fix: { range: [0, 1], text: 'private-fix' },
};

function result({ messages = [warning], filePath = resolve(cwd, 'packages/core/src/probe.ts'),
  errorCount = 0, warningCount = messages.length }: {
  messages?: Linter.LintMessage[]; filePath?: string; errorCount?: number; warningCount?: number;
}) {
  return { filePath, messages, errorCount, warningCount, source: 'private-source' };
}

describe('SonarJS triage reports', () => {
  it('exports portable locations and rule totals without diagnostic text or source', () => {
    const output = sonarTriage([result({})], { cwd });
    expect(JSON.parse(output)).toEqual({
      schemaVersion: 1, analysis: 'syntax-only', status: 'reported',
      totals: { files: 1, warnings: 1, errors: 0, sonarFindings: 1, toolingDiagnostics: 0 },
      rules: { 'sonarjs/no-identical-expressions': 1 },
      diagnostics: [{ file: 'packages/core/src/probe.ts', ruleId: warning.ruleId,
        severity: 1, line: 3, column: 9, fatal: false }],
    });
    for (const secret of [cwd, warning.message, 'private-fix', 'private-source']) {
      expect(output).not.toContain(secret);
    }
  });

  it('separates tooling warnings and parse failures from Sonar rule totals', () => {
    const messages: Linter.LintMessage[] = [warning,
      { ...warning, ruleId: null, message: 'Ignored inline directive' },
      { ...warning, ruleId: null, severity: 2, fatal: true, message: 'private-parser-text' },
    ];
    const results = [result({ messages, errorCount: 1, warningCount: 2 })];
    const report = JSON.parse(sonarTriage(results, { cwd }));
    expect(report.status).toBe('incomplete');
    expect(report.totals).toEqual({ files: 1, warnings: 2, errors: 1,
      sonarFindings: 1, toolingDiagnostics: 2 });
    expect(report.rules).toEqual({ 'sonarjs/no-identical-expressions': 1 });
    expect(report.diagnostics.map(({ ruleId, fatal }: { ruleId: string | null; fatal: boolean }) => ({ ruleId, fatal }))).toEqual([
      { ruleId: warning.ruleId, fatal: false },
      { ruleId: null, fatal: false },
      { ruleId: null, fatal: true },
    ]);
    const summary = sonarSummary(results, { cwd });
    expect(summary).toContain('ESLint diagnostics: 2 (outside SonarJS rule totals).');
    expect(summary).toContain('Incomplete analysis');
    expect(summary).not.toContain('(parser/configuration): 2');
    expect(summary).not.toContain('private-parser-text');
  });

  it('never describes an empty scan as having no findings', () => {
    const report = JSON.parse(sonarTriage([], { cwd }));
    expect(report.status).toBe('incomplete');
    expect(report.totals.files).toBe(0);
    const summary = sonarSummary([], { cwd });
    expect(summary).toContain('No source files analyzed');
    expect(summary).not.toContain('No findings reported');
  });

  it('marks a tooling-only scan incomplete instead of calling it clean', () => {
    const messages: Linter.LintMessage[] = [{ ...warning, ruleId: null }];
    const results = [result({ messages })];
    expect(JSON.parse(sonarTriage(results, { cwd })).status).toBe('incomplete');
    expect(sonarSummary(results, { cwd })).not.toContain('No findings reported');
  });

  it('withholds paths outside the repository, including siblings with the same prefix', () => {
    const results = ['/private/operator-secret.ts', '/workspace/jini-other/private.ts']
      .map(filePath => result({ filePath }));
    const output = sonarTriage(results, { cwd });
    expect(JSON.parse(output).diagnostics.map(({ file }: { file: string }) => file))
      .toEqual(['[outside repository]', '[outside repository]']);
    expect(output).not.toContain('operator-secret');
    expect(output).not.toContain('jini-other');
  });

  it('keeps a clean nonempty report explicit about syntax-only analysis', () => {
    const results = [result({ messages: [], warningCount: 0 })];
    expect(JSON.parse(sonarTriage(results, { cwd })).status).toBe('reported');
    expect(sonarSummary(results, { cwd })).toContain('No findings reported; type-dependent rules require type information');
  });
});
