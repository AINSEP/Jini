import type TS from 'typescript'
import { checkerFor, calleeName, fingerprint, locate, parseGuardSource, walk } from './guard-ast.js'
import type { GuardFinding } from './finding-ratchet.js'
import { deferredTypeScript } from '../checker-libraries.js'

const ts = deferredTypeScript('Host checks')

export interface ErrorCopyPolicy {
  isVagueCopy?: (text: string) => boolean
  isCopyProperty?: (name: string) => boolean
  isCopySink?: (name: string) => boolean
  isTrustedCall?: (expression: string) => boolean
}

const vagueCopy = [
  /^(?:something went wrong|unknown error)[.!…]?$/iu,
  /^(?:an? )?(?:unexpected|unknown) error (?:has )?occurred[.!…]?$/iu,
  /^(?:the )?(?:request|operation|action) failed[.!…]?$/iu,
]
const copyProperties: ReadonlySet<string> = new Set(['error', 'message', 'detail', 'reason'])
const copySinks = /^(?:set(?:Error|Failure|Status)\w*|fail|error|warn)$/u
const trustedCalls: ReadonlySet<string> = new Set([
  'reporter', 'describeFailure', 'recordFailureCopy', 'recordFailureReference',
  'describeActionFailureCopy', 'priorFailure', 'sendFailure', 'dispatch',
])
const trustedCallPattern = /^(?:catalog\w*|\w*Reporter|(?:\w*\.)?reporter\.(?:record|describe))$/u
const errorConstructors: ReadonlySet<string> = new Set(['Error', 'TypeError', 'RangeError'])

export const defaultErrorCopyPolicy: Readonly<Required<ErrorCopyPolicy>> = Object.freeze({
  isVagueCopy: (text: string) => vagueCopy.some(pattern => pattern.test(text)),
  isCopyProperty: (name: string) => copyProperties.has(name),
  isCopySink: (name: string) => copySinks.test(name),
  isTrustedCall: (expression: string) => trustedCalls.has(expression) || trustedCallPattern.test(expression),
})

function bindingNames(name?: TS.BindingName): string[] {
  if (!name) return []
  if (ts.isIdentifier(name)) return [name.text]
  return name.elements.flatMap(element => ts.isBindingElement(element) ? bindingNames(element.name) : [])
}

function declaresCaughtName(node: TS.Node, names: ReadonlySet<string>): boolean {
  if (ts.isFunctionLike(node)) return node.parameters.some(param => bindingNames(param.name).some(name => names.has(name)))
  if (ts.isCatchClause(node)) return bindingNames(node.variableDeclaration?.name).some(name => names.has(name))
  return false
}

function isReference(node: TS.Identifier): boolean {
  const parent = node.parent
  if (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) {
    return parent.name !== node
  }
  return true
}

function usedIn(node: TS.Node, names: ReadonlySet<string>): boolean {
  // A nested handler can redeclare the outer error name without using the outer error at all.
  if (declaresCaughtName(node, names)) return false
  if (ts.isIdentifier(node) && names.has(node.text) && isReference(node)) return true
  return Boolean(ts.forEachChild(node, child => usedIn(child, names) || undefined))
}

type BoundPolicy = Required<ErrorCopyPolicy> & { trusted: (node: TS.Expression) => boolean }

function formatterName(node: TS.Expression, checker: TS.TypeChecker, seen = new Set<TS.Node>()): string | undefined {
  if (seen.has(node)) return
  seen.add(node)
  if (ts.isPropertyAccessExpression(node)) {
    const receiver = formatterName(node.expression, checker, seen)
    return receiver && receiver + '.' + node.name.text
  }
  if (!ts.isIdentifier(node)) return
  return identifierName(node, checker, seen)
}

function identifierName(node: TS.Identifier, checker: TS.TypeChecker, seen: Set<TS.Node>): string | undefined {
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0]
  if (!declaration) return node.text
  if (ts.isImportSpecifier(declaration)) return (declaration.propertyName ?? declaration.name).text
  if (ts.isNamespaceImport(declaration) || ts.isImportClause(declaration)) return node.text
  if (ts.isVariableDeclaration(declaration)) return constFormatter(declaration, checker, seen)
  return
}

function constFormatter(node: TS.VariableDeclaration, checker: TS.TypeChecker, seen: Set<TS.Node>) {
  if (!node.initializer || !(node.parent.flags & ts.NodeFlags.Const)) return
  return formatterName(node.initializer, checker, seen)
}

function sourcedCopy(node: TS.Node, caught: ReadonlySet<string>, policy: BoundPolicy): boolean {
  if (ts.isCallExpression(node) && policy.trusted(node.expression)) return true
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return false
  if (ts.isIdentifier(node) && caught.has(node.text)) return false
  if (ts.isPropertyAccessExpression(node)) return sourcedCopy(node.expression, caught, policy)
  if (ts.isConditionalExpression(node)) return sourcedCopy(node.whenTrue, caught, policy) && sourcedCopy(node.whenFalse, caught, policy)
  // forEachChild short-circuits on a truthy result, so search for an unsourced descendant.
  return !ts.forEachChild(node, child => !sourcedCopy(child, caught, policy) || undefined)
}

function thrownCopy(node: TS.Node): TS.Expression | undefined {
  if (!ts.isThrowStatement(node) || !node.expression || !ts.isNewExpression(node.expression)) return
  if (errorConstructors.has(calleeName(node.expression.expression) ?? '')) return node.expression.arguments?.[0]
}

function printedCopy(node: TS.Node, caught: ReadonlySet<string>, policy: BoundPolicy) {
  if (ts.isThrowStatement(node)) return thrownCopy(node)
  if (ts.isPropertyAssignment(node) && policy.isCopyProperty(node.name.getText().replace(/^['"]|['"]$/gu, ''))) return node.initializer
  if (ts.isCallExpression(node) && policy.isCopySink(calleeName(node.expression) ?? '')) {
    return node.arguments.find(argument => !sourcedCopy(argument, caught, policy))
  }
  return undefined
}

function promiseCatch(node: TS.Node): TS.ArrowFunction | TS.FunctionExpression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'catch') return
  const handler = node.arguments[0]
  if (handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) return handler
}

function enclosingName(owner: TS.Node, node: TS.Node): TS.Node | undefined {
  const named = (owner as TS.NamedDeclaration).name
  if (named) return named
  // Assignment expressions name an otherwise anonymous function by their left-hand side.
  return ts.isBinaryExpression(owner) && owner.right === node ? owner.left : undefined
}

function functionLabel(node: TS.SignatureDeclaration): string {
  const owner = node.parent
  const name = node.name ?? enclosingName(owner, node)
  if (name) return name.getText()
  if (ts.canHaveModifiers(owner) && ts.getModifiers(owner)?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) return 'default'
  const call = ts.isCallExpression(owner) ? owner.expression.getText() : ts.SyntaxKind[owner.kind]
  const body = (node as TS.FunctionLikeDeclaration).body
  return `${call}:${fingerprint(node.getText().slice(0, body ? body.getStart() - node.getStart() : 0))}`
}

function symbolAt(node: TS.Node): string {
  const names: string[] = []
  for (let at: TS.Node | undefined = node; at?.parent; at = at.parent) {
    if (ts.isFunctionLike(at)) names.unshift(functionLabel(at))
    if ((ts.isClassLike(at) || ts.isModuleDeclaration(at)) && at.name) names.unshift(at.name.getText())
  }
  return names.join('/') || '<module>'
}

type Emit = (rule: string, node: TS.Node, message: string) => void

function inspectCatch(node: TS.Node, body: TS.Node, binding: TS.BindingName | undefined, emit: Emit, policy: BoundPolicy) {
  const names = new Set(bindingNames(binding))
  if (!names.size || !usedIn(body, names)) emit('catch-uses-error', node, 'Use the caught error to handle, classify or report the failure.')
  walk(body, candidate => {
    const copy = printedCopy(candidate, names, policy)
    if (copy && !sourcedCopy(copy, names, policy)) emit('catch-reporter-copy', copy, 'Use catalog or reporter words for a failure in a catch.')
  })
}

export function scanErrorSource(file: string, source: string, overrides: ErrorCopyPolicy = {}): GuardFinding[] {
  const ast = parseGuardSource(file, source)
  const config = { ...defaultErrorCopyPolicy, ...overrides }
  let checker: TS.TypeChecker | undefined
  const policy: BoundPolicy = { ...config, trusted(node) {
    const name = formatterName(node, checker ??= checkerFor(ast))
    return name !== undefined && config.isTrustedCall(name)
  } }
  const findings: GuardFinding[] = []
  const emit: Emit = (rule, node, message) => {
    const symbol = symbolAt(node)
    const key = `${symbol.length <= 120 ? symbol : fingerprint(symbol)}:${fingerprint(node.getText(ast))}`
    findings.push({ rule: `errors/${rule}`, file, key, related: [], value: 1, ...locate(ast, node), message })
  }
  walk(ast, node => {
    if ((ts.isStringLiteralLike(node) || ts.isJsxText(node)) && policy.isVagueCopy(node.text.trim())) {
      emit('specific-copy', node, 'Name what failed and give the caller a next step.')
    }
    if (ts.isCatchClause(node)) inspectCatch(node, node.block, node.variableDeclaration?.name, emit, policy)
    const handler = promiseCatch(node)
    if (handler) inspectCatch(handler, handler.body, handler.parameters[0]?.name, emit, policy)
  })
  return findings
}
