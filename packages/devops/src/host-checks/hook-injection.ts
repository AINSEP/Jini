import type TS from 'typescript'
import { calleeName, fingerprint, locate, parseGuardSource, walk } from './guard-ast.js'
import type { GuardFinding } from './finding-ratchet.js'
import { deferredTypeScript } from '../checker-libraries.js'

const ts = deferredTypeScript('Host checks')

const builtins: ReadonlySet<string> = new Set([
  'useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', 'useContext', 'useId', 'useReducer',
  'useLayoutEffect', 'useSyncExternalStore', 'useTransition', 'useDeferredValue', 'useImperativeHandle',
  'useInsertionEffect', 'useOptimistic', 'useActionState', 'useFormStatus', 'use', 'useDebugValue',
])
const wrappers: ReadonlySet<string> = new Set(['memo', 'forwardRef'])
const componentName = /^[A-Z][A-Za-z0-9]+$/
const hookName = /^use[A-Z]/
type Body = TS.ArrowFunction | TS.FunctionExpression | TS.FunctionDeclaration
type Component = { name: string; fn: Body }

function unwrap(node: TS.Expression): TS.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) node = node.expression
  return node
}

function componentFunction(initializer: TS.Expression): Body | undefined {
  let node = unwrap(initializer)
  while (ts.isCallExpression(node) && wrappers.has(calleeName(node.expression) ?? '') && node.arguments[0]) {
    node = unwrap(node.arguments[0])
  }
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node) ? node : undefined
}

function declaredComponent(node: TS.Node): Component | undefined {
  if (ts.isFunctionDeclaration(node) && node.name && node.body) return { name: node.name.text, fn: node }
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return
  const fn = componentFunction(node.initializer)
  return fn && { name: node.name.text, fn }
}

function checkerFor(source: TS.SourceFile): TS.TypeChecker {
  // Binding a single in-memory file gives real lexical shadowing without resolving imports or touching disk.
  const options = { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve, allowJs: true }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = file => file === source.fileName ? source : undefined
  return ts.createProgram([source.fileName], options, host).getTypeChecker()
}

function constAlias(node: TS.Node): TS.Expression | undefined {
  let owner = node
  while (ts.isBindingElement(owner)) owner = owner.parent.parent
  if (!ts.isVariableDeclaration(owner) || !ts.isVariableDeclarationList(owner.parent)) return
  // A mutable alias can be reassigned away from the host-provided hook.
  if (!(owner.parent.flags & ts.NodeFlags.Const)) return
  return owner.initializer
}

function parameterOwner(node: TS.Node): TS.Node | undefined {
  while (ts.isBindingElement(node)) node = node.parent.parent
  return ts.isParameter(node) ? node.parent : undefined
}

function supplied(expression: TS.Expression, fn: Body, checker: TS.TypeChecker, seen: Set<TS.Node>): boolean {
  const node = unwrap(expression)
  if (ts.isPropertyAccessExpression(node)) return supplied(node.expression, fn, checker, seen)
  if (!ts.isIdentifier(node)) return false
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0]
  // Self-referential const initializers can occur in source that has yet to typecheck.
  if (!declaration || seen.has(declaration)) return false
  if (parameterOwner(declaration) === fn) return true
  seen.add(declaration)
  const alias = constAlias(declaration)
  return alias !== undefined && supplied(alias, fn, checker, seen)
}

function reactModule(node: TS.Node): boolean {
  for (let at: TS.Node | undefined = node; at; at = at.parent) {
    if (!ts.isImportDeclaration(at)) continue
    return ts.isStringLiteral(at.moduleSpecifier) && ['react', 'react-dom'].includes(at.moduleSpecifier.text)
  }
  return false
}

function reactBuiltin(callee: TS.Expression, checker: TS.TypeChecker): boolean {
  const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : callee
  const declaration = checker.getSymbolAtLocation(receiver)?.declarations?.[0]
  if (!declaration || !reactModule(declaration)) return false
  if (ts.isImportSpecifier(declaration)) return builtins.has((declaration.propertyName ?? declaration.name).text)
  return ts.isPropertyAccessExpression(callee) && builtins.has(callee.name.text)
}

function inspectCalls(component: Component, sf: TS.SourceFile, checker: TS.TypeChecker, components: ReadonlySet<TS.Node>) {
  const { fn, name } = component
  const findings: GuardFinding[] = []
  function visit(node: TS.Node): void {
    // A nested component gets its own prop scope and finding identity.
    if (node !== fn && components.has(node)) return
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (hookName.test(calleeName(callee) ?? '') && !reactBuiltin(callee, checker) && !supplied(callee, fn, checker, new Set())) {
        const hook = callee.getText(sf)
        findings.push({
          rule: 'hooks/not-injected', file: sf.fileName, key: JSON.stringify([name, hook, fingerprint(node.getText(sf))]),
          related: [], value: 1, line: locate(sf, node).line, message: `Inject ${hook} into ${name} as a prop.`,
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(fn)
  return findings
}

export function scanHookSource(file: string, text: string): GuardFinding[] {
  const sf = parseGuardSource(file, text)
  const components: Component[] = []
  walk(sf, node => {
    const component = declaredComponent(node)
    if (component && componentName.test(component.name) && /[a-z]/.test(component.name)) components.push(component)
  })
  const checker = checkerFor(sf)
  const scopes = new Set(components.map(component => component.fn))
  return components.flatMap(component => inspectCalls(component, sf, checker, scopes))
}
