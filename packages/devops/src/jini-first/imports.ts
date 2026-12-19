import ts from 'typescript';

function moduleLiteral(node: ts.Node): ts.Node | undefined {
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
  function visit(node: ts.Node): void {
    const module = moduleLiteral(node);
    if (module && ts.isStringLiteralLike(module)) imports.add(module.text);
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(path, content, ts.ScriptTarget.Latest));
  return imports;
}
