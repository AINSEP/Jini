/**
 * Reads the value of a TypeScript expression from source, without importing or running it.
 *
 * Tool declarations build their ids and descriptions from constants, templates, spec tables and small
 * helper functions, many inside factories that need a live host. This follows those references. What
 * only a running host knows stays {@link UNKNOWN}.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { ResolveSpecifier } from '../check-capabilities.js';

export const UNKNOWN: unique symbol = Symbol('unknown');
/** Stands in for an unknown part of a longer string, so the known text stays searchable. */
export const GAP = '…';

export type Bindings = ReadonlyMap<ts.ParameterDeclaration, unknown>;

interface Closure { fn: ts.FunctionLikeDeclaration; env: Bindings }

const isClosure = (value: unknown): value is Closure =>
  typeof value === 'object' && value !== null && 'fn' in value && 'env' in value;

/** Helpers that hand their first argument back, possibly after checking or freezing it. */
const IDENTITY = /^(?:defineTool|defineMcpTool|defineMessages|freeze|deepFreeze|structuredClone)$/;
const PURE_METHODS = new Set(['join', 'trim', 'toUpperCase', 'toLowerCase', 'replace', 'replaceAll', 'slice', 'concat',
  'split', 'includes', 'indexOf', 'padEnd', 'charAt', 'repeat', 'at', 'reverse', 'flat', 'sort']);
const CALLBACK_METHODS = new Set(['map', 'flatMap', 'filter', 'find']);
const MAX_DEPTH = 40;
const MAX_STEPS = 20_000;

export class StaticReader {
  private readonly files = new Map<string, ts.SourceFile>();
  private memo = new WeakMap<Bindings, Map<ts.Expression, unknown>>();
  private readonly none: Bindings = new Map();
  private readonly active = new Set<ts.FunctionLikeDeclaration>();
  private steps = 0;
  private readonly imports = new Map<string, unknown>();
  private readonly types = new Map<ts.TypeNode, unknown>();

  constructor(private readonly resolve: ResolveSpecifier) {}

  file(path: string): ts.SourceFile {
    let tree = this.files.get(path);
    if (!tree) {
      tree = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      this.files.set(path, tree);
    }
    return tree;
  }

  value(node: ts.Expression, env: Bindings = this.none, depth = 0): unknown {
    if (depth === 0) this.steps = 0;
    // A declaration that needs more reading than this is computed by the running program.
    if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) return UNKNOWN;
    let known = this.memo.get(env);
    if (!known) this.memo.set(env, known = new Map());
    if (known.has(node)) return known.get(node);
    // Marked first, so a self-referencing constant reads as unknown instead of recursing.
    known.set(node, UNKNOWN);
    const result = this.evaluate(node, env, depth);
    known.set(node, result);
    return result;
  }

  /** Forgets cached values, for a caller that re-parents nodes between reads. */
  forget(): void {
    this.memo = new WeakMap();
  }

  private evaluate(node: ts.Expression, env: Bindings, depth: number): unknown {
    const next = (child: ts.Expression): unknown => this.value(child, env, depth + 1);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) return next(node.expression);
    if (ts.isTemplateExpression(node)) {
      return node.templateSpans.reduce((text, span) => text + asText(next(span.expression)) + span.literal.text, node.head.text);
    }
    if (ts.isBinaryExpression(node)) return this.binary(node, next);
    if (ts.isConditionalExpression(node)) {
      const condition = next(node.condition);
      if (condition !== UNKNOWN) return next(condition ? node.whenTrue : node.whenFalse);
      const first = next(node.whenTrue);
      return first === UNKNOWN ? next(node.whenFalse) : first;
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.flatMap(element => {
        if (!ts.isSpreadElement(element)) return [next(element)];
        const spread = next(element.expression);
        return Array.isArray(spread) ? spread : [UNKNOWN];
      });
    }
    if (ts.isObjectLiteralExpression(node)) return this.object(node, env, depth);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return { fn: node, env };
    if (ts.isIdentifier(node)) return this.identifier(node, node.text, env, depth);
    if (ts.isPropertyAccessExpression(node)) {
      const owner = next(node.expression);
      // The two zod accessors a tool builder uses to reuse one member of a schema.
      if (isZod(owner) && node.name.text === 'shape') return owner.properties;
      if (isZod(owner) && node.name.text === 'options') return owner.anyOf;
      return member(owner, node.name.text);
    }
    if (ts.isElementAccessExpression(node)) {
      const key = next(node.argumentExpression);
      return typeof key === 'string' || typeof key === 'number' ? member(next(node.expression), String(key)) : UNKNOWN;
    }
    if (ts.isCallExpression(node)) return this.call(node, env, depth);
    return UNKNOWN;
  }

  private binary(node: ts.BinaryExpression, next: (child: ts.Expression) => unknown): unknown {
    const operator = node.operatorToken.kind;
    const left = next(node.left);
    if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken) {
      return left === UNKNOWN || left === undefined || left === null || left === '' ? next(node.right) : left;
    }
    if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      const right = next(node.right);
      return left === UNKNOWN || right === UNKNOWN ? UNKNOWN : left === right;
    }
    if (operator !== ts.SyntaxKind.PlusToken) return UNKNOWN;
    const right = next(node.right);
    if (typeof left === 'number' && typeof right === 'number') return left + right;
    return typeof left === 'string' || typeof right === 'string' ? asText(left) + asText(right) : UNKNOWN;
  }

  private object(node: ts.ObjectLiteralExpression, env: Bindings, depth: number): unknown {
    const result: Record<string, unknown> = {};
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = this.value(property.expression, env, depth + 1);
        if (spread && typeof spread === 'object') Object.assign(result, spread);
        continue;
      }
      const name = property.name && (ts.isComputedPropertyName(property.name)
        ? this.value(property.name.expression, env, depth + 1)
        : (property.name as ts.Identifier).text);
      if (typeof name !== 'string') continue;
      if (ts.isPropertyAssignment(property)) result[name] = this.value(property.initializer, env, depth + 1);
      else if (ts.isShorthandPropertyAssignment(property)) result[name] = this.identifier(property, name, env, depth);
      else if (ts.isMethodDeclaration(property)) result[name] = { fn: property, env };
    }
    return result;
  }

  private call(node: ts.CallExpression, env: Bindings, depth: number): unknown {
    const next = (child: ts.Expression): unknown => this.value(child, env, depth + 1);
    const callee = node.expression;
    const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
    if (IDENTITY.test(calleeName)) return node.arguments[0] ? next(node.arguments[0]) : UNKNOWN;
    const schema = this.zod(node, next);
    if (schema !== UNKNOWN) return schema;
    if (ts.isPropertyAccessExpression(callee)) {
      const owner = callee.expression.getText();
      if (owner === 'Object' && node.arguments[0]) {
        const target = next(node.arguments[0]);
        if (!target || typeof target !== 'object') return UNKNOWN;
        if (calleeName === 'values') return Object.values(target);
        if (calleeName === 'keys') return Object.keys(target);
        if (calleeName === 'entries') return Object.entries(target);
        if (calleeName === 'fromEntries' && Array.isArray(target)) return Object.fromEntries(target as [string, unknown][]);
        return UNKNOWN;
      }
      const receiver = next(callee.expression);
      if (Array.isArray(receiver) && CALLBACK_METHODS.has(calleeName)) {
        const callback = node.arguments[0] && next(node.arguments[0]);
        if (!isClosure(callback)) return UNKNOWN;
        if (calleeName === 'filter') return receiver;
        if (calleeName === 'find') return receiver.find((item, index) => this.apply(callback, [item, index], depth) === true) ?? UNKNOWN;
        const mapped = receiver.map((item, index) => this.apply(callback, [item, index], depth));
        return calleeName === 'flatMap' ? mapped.flat() : mapped;
      }
      if ((typeof receiver === 'string' || Array.isArray(receiver)) && PURE_METHODS.has(calleeName)) {
        const args = node.arguments.map(next);
        if (args.includes(UNKNOWN)) return UNKNOWN;
        const values = Array.isArray(receiver) && calleeName === 'join' ? receiver.map(asText) : receiver;
        const method = (values as unknown as Record<string, (...input: unknown[]) => unknown>)[calleeName];
        return method ? method.apply(values, args) : UNKNOWN;
      }
    }
    const target = next(callee);
    return isClosure(target) ? this.apply(target, node.arguments.map(next), depth) : UNKNOWN;
  }

  /** A zod builder chain, read as the JSON Schema shape it describes: property names and descriptions. */
  private zod(node: ts.CallExpression, next: (child: ts.Expression) => unknown): unknown {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) return UNKNOWN;
    const method = callee.name.text;
    const [first] = node.arguments;
    if (ts.isIdentifier(callee.expression) && callee.expression.text === 'z') {
      const argument = first ? next(first) : undefined;
      if (method === 'toJSONSchema') return argument;
      if (/^(?:strictObject|looseObject|object)$/.test(method)) return { $zod: true, type: 'object', properties: argument };
      if (method === 'array') return { $zod: true, type: 'array', items: argument };
      if (method === 'enum') return { $zod: true, enum: argument };
      if (method === 'union' || method === 'discriminatedUnion') {
        return { $zod: true, anyOf: node.arguments[1] ? next(node.arguments[1]) : argument };
      }
      if (/^(?:optional|nullable)$/.test(method) && isZod(argument)) return argument;
      if (method === 'literal') return { $zod: true, value: argument };
      return { $zod: true };
    }
    const receiver = next(callee.expression);
    if (!isZod(receiver)) return UNKNOWN;
    if (method === 'describe' && first) return { ...receiver, description: next(first) };
    if (method === 'omit' && first) {
      const dropped = Object.keys(next(first) as object);
      return { ...receiver, properties: Object.fromEntries(Object.entries(receiver.properties as object ?? {})
        .filter(([name]) => !dropped.includes(name))) };
    }
    if ((method === 'extend' || method === 'merge') && first) {
      const added = next(first);
      const extra = isZod(added) ? added.properties : added;
      return { ...receiver, properties: { ...receiver.properties as object, ...extra as object } };
    }
    return receiver;
  }

  apply(closure: Closure, args: readonly unknown[], depth = 0): unknown {
    if (this.active.has(closure.fn)) return UNKNOWN;
    const env = new Map(closure.env);
    closure.fn.parameters.forEach((parameter, index) => env.set(parameter, args[index]));
    const body = closure.fn.body;
    if (!body) return UNKNOWN;
    const returned = ts.isBlock(body) ? lastReturn(body) : body;
    if (!returned) return UNKNOWN;
    this.active.add(closure.fn);
    try {
      return this.value(returned, env, depth + 1);
    } finally {
      this.active.delete(closure.fn);
    }
  }

  /** Finds what `name` refers to from `from`: a parameter, a local, a top-level declaration or an import. */
  private identifier(from: ts.Node, name: string, env: Bindings, depth: number): unknown {
    if (depth > MAX_DEPTH) return UNKNOWN;
    if (name === 'undefined') return undefined;
    for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
      if (ts.isFunctionLike(scope)) {
        for (const parameter of (scope as ts.FunctionLikeDeclaration).parameters) {
          if (!declares(parameter.name, name)) continue;
          const found = bound(parameter.name, name,
            env.has(parameter) ? env.get(parameter) : this.declaredValue(parameter.type, depth));
          if (found) return found.value === undefined && parameter.initializer
            ? this.value(parameter.initializer, env, depth + 1) : found.value;
        }
      }
      if (ts.isForOfStatement(scope) && ts.isVariableDeclarationList(scope.initializer)) {
        const target = scope.initializer.declarations[0];
        const list = target && declares(target.name, name) ? this.value(scope.expression, env, depth + 1) : undefined;
        // A loop has one value per turn; callers that need every turn expand it themselves.
        if (list !== undefined) return UNKNOWN;
      }
      if (ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope)) {
        const found = this.declared(scope.statements, name, env, depth);
        if (found) return found.value;
      }
    }
    return UNKNOWN;
  }

  /**
   * A parameter nobody in the tree passes can still name its value: `ReturnType<typeof table>` means
   * whatever `table` returns.
   */
  private declaredValue(type: ts.TypeNode | undefined, depth: number): unknown {
    if (!type || depth > MAX_DEPTH) return UNKNOWN;
    if (!this.types.has(type)) {
      this.types.set(type, UNKNOWN);
      this.types.set(type, this.readType(type, depth));
    }
    return this.types.get(type);
  }

  private readType(type: ts.TypeNode, depth: number): unknown {
    if (ts.isTypeLiteralNode(type)) {
      return Object.fromEntries(type.members.filter(ts.isPropertySignature).map(member =>
        [(member.name as ts.Identifier).text, this.declaredValue(member.type, depth + 1)]));
    }
    if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return UNKNOWN;
    const [argument] = type.typeArguments ?? [];
    if (type.typeName.text === 'ReturnType' && argument && ts.isTypeQueryNode(argument) && ts.isIdentifier(argument.exprName)) {
      const target = this.identifier(argument, argument.exprName.text, this.none, depth + 1);
      return isClosure(target) ? this.apply(target, [UNKNOWN], depth + 1) : UNKNOWN;
    }
    const alias = type.getSourceFile().statements.filter(ts.isTypeAliasDeclaration)
      .find(statement => statement.name.text === (type.typeName as ts.Identifier).text);
    return alias ? this.declaredValue(alias.type, depth + 1) : UNKNOWN;
  }

  private declared(statements: ts.NodeArray<ts.Statement>, name: string, env: Bindings, depth: number): { value: unknown } | undefined {
    for (const statement of statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!declares(declaration.name, name)) continue;
          const whole = declaration.initializer ? this.value(declaration.initializer, env, depth + 1) : UNKNOWN;
          return bound(declaration.name, name, whole);
        }
      } else if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
        return { value: { fn: statement, env } };
      } else if (ts.isImportDeclaration(statement)) {
        const bindings = statement.importClause?.namedBindings;
        const element = bindings && ts.isNamedImports(bindings)
          ? bindings.elements.find(item => item.name.text === name) : undefined;
        if (element) {
          return { value: this.exported(statement.getSourceFile().fileName,
            (statement.moduleSpecifier as ts.StringLiteral).text, (element.propertyName ?? element.name).text, depth) };
        }
      }
    }
    return undefined;
  }

  /** The declaration of `name` as exported by `specifier`, following re-exports. */
  exported(fromFile: string, specifier: string, name: string, depth = 0): unknown {
    const path = this.resolve(fromFile, specifier);
    if (!path || !/\.[cm]?[jt]sx?$/.test(path) || depth > MAX_DEPTH) return UNKNOWN;
    // Barrels re-export each other, so each name is looked up once per module.
    const key = `${path}#${name}`;
    if (!this.imports.has(key)) {
      this.imports.set(key, UNKNOWN);
      this.imports.set(key, this.lookUp(path, name, depth));
    }
    return this.imports.get(key);
  }

  private lookUp(path: string, name: string, depth: number): unknown {
    const tree = this.file(path);
    for (const statement of tree.statements) {
      if (!ts.isExportDeclaration(statement)) continue;
      const from = statement.moduleSpecifier && (statement.moduleSpecifier as ts.StringLiteral).text;
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        const element = clause.elements.find(item => item.name.text === name);
        if (!element) continue;
        const local = (element.propertyName ?? element.name).text;
        return from ? this.exported(path, from, local, depth + 1)
          : this.declared(tree.statements, local, this.none, depth + 1)?.value ?? UNKNOWN;
      }
      if (!clause && from) {
        const found = this.exported(path, from, name, depth + 1);
        if (found !== UNKNOWN) return found;
      }
    }
    const found = this.declared(tree.statements, name, this.none, depth + 1);
    return found ? found.value : UNKNOWN;
  }
}

const isZod = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && '$zod' in value;

export function asText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : GAP;
}

function member(owner: unknown, key: string): unknown {
  if (Array.isArray(owner) && key === 'length') return owner.length;
  if (!owner || typeof owner !== 'object') return UNKNOWN;
  return Object.hasOwn(owner, key) ? (owner as Record<string, unknown>)[key] : UNKNOWN;
}

function declares(pattern: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(pattern)) return pattern.text === name;
  return pattern.elements.some(element => ts.isBindingElement(element) && declares(element.name, name));
}

/** The part of `whole` that `name` receives from a plain or destructuring pattern. */
function bound(pattern: ts.BindingName, name: string, whole: unknown): { value: unknown } | undefined {
  if (ts.isIdentifier(pattern)) return pattern.text === name ? { value: whole } : undefined;
  for (const [index, element] of pattern.elements.entries()) {
    if (!ts.isBindingElement(element)) continue;
    const key = ts.isArrayBindingPattern(pattern) ? String(index)
      : ((element.propertyName ?? element.name) as ts.Identifier).text;
    const part = whole === UNKNOWN || !whole ? UNKNOWN : (whole as Record<string, unknown>)[key];
    const found = bound(element.name, name, part);
    if (found) return found;
  }
  return undefined;
}

function lastReturn(body: ts.Block): ts.Expression | undefined {
  return [...body.statements].reverse().find(ts.isReturnStatement)?.expression;
}
