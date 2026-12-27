/** A fallback at the idiom boundary must hand the original failure to an observer. */
const names = new Set(['orFallback', 'orFallbackSync']);
const fromIdioms = /(?:^|\/)errors\/idioms(?:\.[cm]?[jt]s)?$/;

function hasObserver(options) {
  if (options?.type !== 'ObjectExpression') return false;
  // Only the last explicit property can prove what will be used after an override.
  const observer = options.properties.findLast(property =>
    property.type === 'SpreadElement' || property.computed || property.key.name === 'observe' || property.key.value === 'observe');
  if (!observer || observer.type !== 'Property' || observer.computed) return false;
  return ['Identifier', 'ArrowFunctionExpression', 'FunctionExpression', 'MemberExpression'].includes(observer.value.type)
    && observer.value.name !== 'undefined';
}

function fallbackCall(callee, imported, namespaces) {
  if (callee.type === 'Identifier') return imported.has(callee.name);
  if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier') return false;
  return namespaces.has(callee.object.name) && names.has(callee.computed ? callee.property.value : callee.property.name);
}

export default {
  meta: { type: 'problem', schema: [], messages: {
    missing: 'Pass an explicit observe callback to the fallback so the original failure is visible.',
  } },
  create(context) {
    const imported = new Set();
    const namespaces = new Set();
    return {
      Program(program) {
        for (const node of program.body) {
          if (node.type !== 'ImportDeclaration' || !fromIdioms.test(node.source.value)) continue;
          for (const specifier of node.specifiers) {
            if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(specifier.local.name);
            if (names.has(specifier.imported?.name ?? specifier.imported?.value)) imported.add(specifier.local.name);
          }
        }
      },
      CallExpression(node) {
        if (!fallbackCall(node.callee, imported, namespaces) || hasObserver(node.arguments[1])) return;
        context.report({ node, messageId: 'missing' });
      },
    };
  },
};
