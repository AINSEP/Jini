import { createHash } from 'node:crypto'
import type TS from 'typescript'
import { deferredTypeScript } from '../checker-libraries.js'

const ts = deferredTypeScript('Host checks')

export function fingerprint(text: string): string {
  return createHash('sha256').update(text.trim().replace(/\s+/gu, ' ')).digest('hex').slice(0, 20)
}

export function parseGuardSource(file: string, text: string): TS.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
}

export function locate(sf: TS.SourceFile, node: TS.Node) {
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
  return { line: line + 1, column: character + 1 }
}

export function calleeName(expression: TS.Expression): string | undefined {
  if (ts.isIdentifier(expression)) return expression.text
  return ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined
}

export function walk(node: TS.Node, visit: (node: TS.Node) => void): void {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

export function checkerFor(source: TS.SourceFile): TS.TypeChecker {
  // Binding a single in-memory file gives real lexical shadowing without resolving imports or touching disk.
  const options = { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve, allowJs: true }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = file => file === source.fileName ? source : undefined
  return ts.createProgram([source.fileName], options, host).getTypeChecker()
}
