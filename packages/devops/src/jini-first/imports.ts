import type TS from 'typescript';
import { loadTypeScript } from '../checker-libraries.js';

const ts = loadTypeScript('Jini-first checks');

function moduleLiteral(node: TS.Node): TS.Node | undefined {
  if (ts.isImportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  // Dynamic import and CommonJS require are imports too. Other calls and strings are not.
  const loadsModule = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
  return loadsModule ? node.arguments[0] : undefined;
}

export function actualImports(path: string, content: string): Set<string> {
  const imports = new Set<string>();
  function visit(node: TS.Node): void {
    const module = moduleLiteral(node);
    if (module && ts.isStringLiteralLike(module)) imports.add(module.text);
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(path, content, ts.ScriptTarget.Latest));
  return imports;
}


function bindingNames(name: TS.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  // Exported destructuring declares each leaf binding.
  return name.elements.flatMap(element => ts.isBindingElement(element) ? bindingNames(element.name) : []);
}

function declaredExports(node: TS.Statement): string[] {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  if (!modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) return [];
  if (ts.isVariableStatement(node)) {
    return node.declarationList.declarations.flatMap(declaration => bindingNames(declaration.name));
  }
  const name = (node as TS.DeclarationStatement).name;
  return name && ts.isIdentifier(name) ? [name.text] : [];
}

function isSharedReexport(node: TS.ExportDeclaration, specifier: TS.ExportSpecifier, shared?: ReadonlyMap<string, string>): boolean {
  const module = node.moduleSpecifier;
  const original = specifier.propertyName ?? specifier.name;
  return Boolean(module && ts.isStringLiteralLike(module) && original.text === specifier.name.text
    && shared?.get(original.text) === module.text);
}

function statementExports(node: TS.Statement, shared?: ReadonlyMap<string, string>): string[] {
  if (ts.isExportDeclaration(node)) {
    const clause = node.exportClause;
    if (!clause) return [];
    // Forwarding the same public name from the shared implementation adds no local export to check.
    return ts.isNamedExports(clause)
      ? clause.elements.filter(element => !isSharedReexport(node, element, shared)).map(element => element.name.text)
      : [clause.name.text];
  }
  if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) return [node.expression.text];
  return declaredExports(node);
}

function commonJsExports(node: TS.Statement): string[] {
  if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return [];
  const { left, operatorToken, right } = node.expression;
  if (operatorToken.kind !== ts.SyntaxKind.EqualsToken) return [];
  const target = left.getText();
  const property = /^(?:module\.)?exports\.([\w$]+)$/.exec(target)?.[1];
  if (property) return [property];
  // CommonJS can publish all named members by assigning an object at once.
  if (target !== 'module.exports' || !ts.isObjectLiteralExpression(right)) return [];
  return right.properties.flatMap(({ name }) => name && ts.isIdentifier(name) ? [name.text] : []);
}

export function actualExports(path: string, content: string, shared?: ReadonlyMap<string, string>): string[] {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  return source.statements.flatMap(statement => [...statementExports(statement, shared), ...commonJsExports(statement)]);
}
