import ts from 'typescript';
import { projectRoot } from './compiler.js';
import type { GeneratedAppFinding } from './index.js';

function isObjectParameter(checker: ts.TypeChecker, parameter: ts.ParameterDeclaration): boolean {
  if (parameter.dotDotDotToken || ts.isArrayBindingPattern(parameter.name)) return false;
  if (ts.isObjectBindingPattern(parameter.name)) return true;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(parameter));
  return Boolean(type.flags & ts.TypeFlags.Object) && !checker.isArrayType(type) &&
    !checker.isTupleType(type) && type.getCallSignatures().length === 0;
}

function unwrapExpression(node: ts.Node): ts.Node {
  // Parentheses and type wrappers do not change the exported function's calling convention.
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
         ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node) ||
         ts.isNonNullExpression(node) || ts.isPartiallyEmittedExpression(node)) {
    node = node.expression;
  }
  return node;
}

function functionDeclaration(checker: ts.TypeChecker, exported: ts.Symbol) {
  const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  let node: ts.Node | undefined = symbol.valueDeclaration;
  if (node && ts.isVariableDeclaration(node)) node = node.initializer;
  if (node && ts.isExportAssignment(node)) node = node.expression;
  if (!node) return undefined;
  node = unwrapExpression(node);
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return node;
  return undefined;
}

function validParameters(checker: ts.TypeChecker, parameters: readonly ts.ParameterDeclaration[]): boolean {
  const optional = parameters[1];
  return parameters.length <= 2 && parameters.every(parameter => isObjectParameter(checker, parameter)) &&
    (!optional || Boolean(optional.initializer ?? optional.questionToken));
}

function signatureFinding(fn: ts.FunctionLikeDeclaration): GeneratedAppFinding {
  const source = fn.getSourceFile();
  return {
    path: source.fileName.slice(projectRoot.length), line: source.getLineAndCharacterOfPosition(fn.getStart()).line + 1,
    rule: 'function-shape', severity: 'error',
  };
}

function exportedFunctions(checker: ts.TypeChecker, file: ts.SourceFile): ts.FunctionLikeDeclaration[] {
  const namespace = checker.getSymbolAtLocation(file);
  if (!namespace) return [];
  return checker.getExportsOfModule(namespace).flatMap(symbol => {
    const fn = functionDeclaration(checker, symbol);
    return fn ? [fn] : [];
  });
}

export function signatureFindings(program: ts.Program, files: readonly ts.SourceFile[]): GeneratedAppFinding[] {
  const checker = program.getTypeChecker();
  // Re-exports share the same function and should only be reported at its declaration.
  const functions = new Set(files.flatMap(file => exportedFunctions(checker, file)));
  return [...functions].filter(fn => !validParameters(checker, fn.parameters)).map(signatureFinding);
}

function localEdges(file: ts.SourceFile, checker: ts.TypeChecker): string[] {
  const imports = ts.preProcessFile(file.text, true, true).importedFiles;
  return imports.flatMap(item => {
    const node = nodeAt(file, item.pos);
    const target = node ? checker.getSymbolAtLocation(node)?.valueDeclaration?.getSourceFile() : undefined;
    return target?.fileName.startsWith(projectRoot) ? [target.fileName] : [];
  });
}

function nodeAt(node: ts.Node, position: number): ts.Node | undefined {
  return ts.forEachChild(node, child => {
    if (child.getStart() > position || child.end <= position) return undefined;
    return ts.isStringLiteralLike(child) ? child : nodeAt(child, position);
  });
}

export function cycleFindings(program: ts.Program, files: readonly ts.SourceFile[]): GeneratedAppFinding[] {
  const checker = program.getTypeChecker();
  const edges = new Map(files.map(file => [file.fileName, localEdges(file, checker)]));
  const active = new Set<string>();
  const visited = new Set<string>();
  const findings: GeneratedAppFinding[] = [];
  function visit(path: string) {
    if (visited.has(path)) return;
    active.add(path);
    for (const target of edges.get(path) ?? []) {
      // A back edge identifies a cycle. Completed dependencies can be shared safely.
      if (active.has(target)) findings.push({ path: path.slice(projectRoot.length), line: 1, rule: 'no-circular', severity: 'error' });
      else visit(target);
    }
    active.delete(path);
    visited.add(path);
  }
  for (const file of files) visit(file.fileName);
  return findings;
}
