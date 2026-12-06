/**
 * Resolve the nearest binding before interpreting its definition, so a shadow never falls through.
 * @param {{ sourceCode: import('eslint').SourceCode, node: import('estree').Node, name: string }} required
 * @returns {import('eslint').Scope.Variable | undefined}
 */
export function resolveBinding({ sourceCode, node, name }, _optional = {}) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable) return variable;
  }
  return undefined;
}
