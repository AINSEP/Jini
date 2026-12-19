import { createHash } from 'node:crypto'
import ts from 'typescript'

export function fingerprint(text: string): string {
  return createHash('sha256').update(text.trim().replace(/\s+/gu, ' ')).digest('hex').slice(0, 20)
}

export function parseGuardSource(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
}

export function locate(sf: ts.SourceFile, node: ts.Node) {
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
  return { line: line + 1, column: character + 1 }
}

export function calleeName(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) return expression.text
  return ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined
}

export function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}
