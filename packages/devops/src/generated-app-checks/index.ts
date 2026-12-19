import { ESLint } from 'eslint';
import parser from '@typescript-eslint/parser';
import sonarjs from 'eslint-plugin-sonarjs';
import { actionableDiagnostic, createSourceProgram, projectRoot } from './compiler.js';
import { signatureFindings, cycleFindings } from './structure.js';

export type GeneratedAppFinding = {
  path: string;
  line: number;
  rule: string;
  severity: 'warning' | 'error';
};

function sourceMap(sources: Readonly<Record<string, string>>): Map<string, string> {
  // Ambient declarations supplied by the app can hide type errors in implementation files.
  const files = Object.entries(sources).filter(([path]) => !/\.d\.[cm]?ts$/u.test(path));
  // Bound the in-memory corpus before creating compiler or linter state.
  if (!files.length || files.length > 300) throw new Error('Expected 1 to 300 source files');
  let size = 0;
  const validated = new Map<string, string>();
  for (const [path, text] of files.sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^(?:[\w@()+[\]-][\w@.()+[\]-]*\/)*[\w@()+[\]-][\w@.()+[\]-]*\.[cm]?[jt]sx?$/u.test(path)) {
      throw new Error('Expected a safe relative JavaScript or TypeScript source path');
    }
    // Both analyzers must examine every selected file. Lint always ignores dependency directories.
    if (path.split('/').includes('node_modules')) throw new Error('Dependency files are outside the source check');
    size += Buffer.byteLength(text);
    if (size > 2_000_000) throw new Error('Source corpus exceeds 2 MB');
    validated.set(projectRoot + path, text);
  }
  return validated;
}

async function lintFindings(files: ReadonlyMap<string, string>): Promise<GeneratedAppFinding[]> {
  const lint = new ESLint({
    ignore: false, overrideConfigFile: true, allowInlineConfig: false,
    overrideConfig: [{
      files: ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
      languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { sonarjs },
      rules: {
        complexity: ['error', 10], 'sonarjs/cognitive-complexity': ['error', 10], 'no-debugger': 'error',
        'max-lines-per-function': ['warn', { max: 50, skipBlankLines: true, skipComments: true, IIFEs: true }],
      },
    }],
  });
  const findings: GeneratedAppFinding[] = [];
  for (const [filename, text] of files) {
    const path = filename.slice(projectRoot.length);
    const [report] = await lint.lintText(text, { filePath: path });
    // Treat unexamined files as a check failure.
    if (!report) throw new Error('Linter returned no result for a selected file');
    for (const item of report.messages) {
      findings.push({ path, line: item.line ?? 1, rule: item.ruleId ?? 'parse', severity: item.severity === 2 ? 'error' : 'warning' });
    }
  }
  return findings;
}

/** Analyze app code as data. Hosts should isolate the process and set a wall-clock timeout. */
export async function checkGeneratedApp(
  { sources }: { sources: Readonly<Record<string, string>> },
  { browser = false }: { browser?: boolean } = {},
): Promise<{ findings: GeneratedAppFinding[]; ok: boolean }> {
  const map = sourceMap(sources);
  const program = createSourceProgram(map, browser);
  const files = program.getSourceFiles().filter(file => map.has(file.fileName));
  const findings = await lintFindings(map);
  if (program.getGlobalDiagnostics().length) throw new Error('Compiler library setup failed');
  for (const file of files) {
    const issues = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
    for (const issue of issues.filter(actionableDiagnostic)) {
      findings.push({
        path: file.fileName.slice(projectRoot.length), line: file.getLineAndCharacterOfPosition(issue.start).line + 1,
        rule: `TS${issue.code}`, severity: 'error',
      });
    }
  }
  findings.push(...signatureFindings(program, files), ...cycleFindings(program, files));
  return { findings, ok: !findings.some(finding => finding.severity === 'error') };
}
