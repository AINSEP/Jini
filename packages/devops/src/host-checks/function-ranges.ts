import type TS from 'typescript'
import { loadTypeScript } from '../checker-libraries.js'

const ts = loadTypeScript('Host checks')

export type FunctionRange = { start: number; end: number; name: string }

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

function addRange(ranges: FunctionRange[], node: TS.Node, source: TS.SourceFile, name: string, start = node): void {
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
export function functionRanges(source: TS.SourceFile): FunctionRange[] {
  const ranges: FunctionRange[] = []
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
