import type { ESLint } from 'eslint'
import type TS from 'typescript'
import { complexityScore, type Limits, type Violation } from './complexity.js'
import { loadEslint, loadSonarjs, loadTypeScript, loadTypeScriptEslintParser } from '../checker-libraries.js'

const ts = loadTypeScript('Host checks')
const eslint = loadEslint('Host checks')
const tsParser = loadTypeScriptEslintParser('Host checks')
const sonarjs = loadSonarjs('Host checks')

type Range = { start: number; end: number; name: string }

function namedParent(node: TS.Node): node is TS.VariableDeclaration | TS.PropertyAssignment | TS.PropertyDeclaration {
  return ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)
}

function functionLabel(node: TS.FunctionLikeDeclaration, source: TS.SourceFile): string {
  if (ts.isConstructorDeclaration(node)) return 'constructor'
  if (node.name) return node.name.getText(source)
  const parent = node.parent
  if (namedParent(parent)) return parent.name.getText(source)
  if (ts.isBinaryExpression(parent) && parent.right === node) return parent.left.getText(source)
  if (ts.isCallExpression(parent)) return parent.expression.getText(source) + ' callback'
  return '<anonymous>'
}

function containerLabel(node: TS.Node, source: TS.SourceFile): string | undefined {
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) return node.name?.getText(source)
  if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) {
    if (node.initializer && ts.isObjectLiteralExpression(node.initializer)) return node.name.getText(source)
  }
}

function addRange(ranges: Range[], node: TS.Node, source: TS.SourceFile, name: string, start = node): void {
  ranges.push({ start: start.getStart(source), end: node.end, name })
}

function functionStart(node: TS.FunctionLikeDeclaration): TS.Node {
  const expression = ts.isArrowFunction(node) || ts.isFunctionExpression(node)
  // ESLint can report a function expression at its owning declaration.
  return expression && namedParent(node.parent) ? node.parent : node
}

function qualify(base: string, counts: Map<string, number>): string {
  const count = (counts.get(base) ?? 0) + 1
  counts.set(base, count)
  return count === 1 ? base : base + '#' + count
}

/** Index function ranges and their lexical names once per file, in O(nodes) time and space. */
export function functionRanges(source: TS.SourceFile): Range[] {
  const ranges: Range[] = []
  const counts = new Map<string, number>()

  function visitScope(node: TS.Node, parents: string[]): string[] {
    if (ts.isFunctionLike(node) && 'body' in node && node.body) {
      const name = qualify([...parents, functionLabel(node, source)].join('.'), counts)
      addRange(ranges, node, source, name, functionStart(node))
      return [name]
    }
    if (ts.isClassStaticBlockDeclaration(node)) {
      const name = [...parents, '<static block>'].join('.')
      addRange(ranges, node, source, name)
      return [name]
    }
    if (ts.isPropertyDeclaration(node) && node.initializer) {
      addRange(ranges, node, source, [...parents, node.name.getText(source), '<initializer>'].join('.'))
    }
    const label = containerLabel(node, source)
    return label === undefined ? parents : [...parents, label]
  }

  function visit(node: TS.Node, parents: string[]): void {
    const scope = visitScope(node, parents)
    ts.forEachChild(node, child => visit(child, scope))
  }

  visit(source, [])
  return ranges
}

function toViolation(message: ESLint.LintResult['messages'][number], source: TS.SourceFile, ranges: Range[]): Violation {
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
