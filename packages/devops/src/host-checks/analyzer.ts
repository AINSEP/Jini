import type { ESLint } from 'eslint'
import type TS from 'typescript'
import { functionRanges, type FunctionRange } from './function-ranges.js'
import { complexityScore, type Limits, type Violation } from './complexity.js'
import { loadEslint, loadSonarjs, loadTypeScript, loadTypeScriptEslintParser } from '../checker-libraries.js'

const ts = loadTypeScript('Host checks')
const eslint = loadEslint('Host checks')
const tsParser = loadTypeScriptEslintParser('Host checks')
const sonarjs = loadSonarjs('Host checks')

function toViolation(message: ESLint.LintResult['messages'][number], source: TS.SourceFile, ranges: FunctionRange[]): Violation {
  const { rule, value } = complexityScore(message.ruleId, message.message)
  const position = source.getPositionOfLineAndCharacter(message.line - 1, message.column - 1)
  const match = ranges.filter(range => range.start <= position && position < range.end)
    .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]
  if (!match) throw new TypeError('Analyzer did not identify a function')
  return { file: source.fileName, function: match.name, line: message.line, rule, value }
}

export function createComplexityAnalyzer(root: string, limits: Limits) {
  const lint = new eslint.ESLint({
    cwd: root,
    ignore: false,
    overrideConfigFile: true,
    allowInlineConfig: false,
    overrideConfig: [{
      files: ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
      languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { sonarjs },
      rules: { complexity: ['error', limits.cyclomatic], 'sonarjs/cognitive-complexity': ['error', limits.cognitive] },
    }],
  })
  return async (file: string, text: string): Promise<Violation[]> => {
    const [report] = await lint.lintText(text, { filePath: file, warnIgnored: true })
    if (!report) throw new TypeError('Analyzer returned no report for source file')
    if (report.messages.length === 0) return []
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const ranges = functionRanges(source)
    return report.messages.map(message => toViolation(message, source, ranges))
  }
}
