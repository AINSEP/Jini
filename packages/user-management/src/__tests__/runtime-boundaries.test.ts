import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { it, expect } from 'vitest';
const root=fileURLToPath(new URL('../',import.meta.url));
it('core and server import closures never reach React, admin, or browser ui-kit',()=>{
  const visited=new Set<string>();
  function visit(file:string){
    if(visited.has(file))return;visited.add(file);
    const ast=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
    function inspect(node:ts.Node){
      let specifier:string|undefined;
      if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))specifier=node.moduleSpecifier.text;
      if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword){const arg=node.arguments[0];expect(arg&&ts.isStringLiteral(arg)).toBe(true);if(arg&&ts.isStringLiteral(arg))specifier=arg.text;}
      if(specifier){expect(specifier,file).not.toMatch(/^(react(?:-dom)?(?:\/|$)|@jini-ai\/(?:admin|ui(?:-kit)?)(?:\/|$))/);
        if(specifier.startsWith('.'))visit(resolve(dirname(file),specifier.replace(/\.js$/,'.ts')));
      }
      ts.forEachChild(node,inspect);
    }
    inspect(ast);
  }
  visit(resolve(root,'core/index.ts'));visit(resolve(root,'server/index.ts'));expect(visited.size).toBeGreaterThan(20);
});
