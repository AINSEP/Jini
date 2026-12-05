const CLOCK = new Set(['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame']);
const EVENTS = new Set(['on', 'once', 'addListener', 'prependListener', 'addEventListener', 'handle', 'handleOnce']);
const WATCH = new Set(['watch', 'watchFile']);

function callbackIndexes(callee) {
  const name = callee.type === 'MemberExpression' ? callee.property.name : callee.name;
  if (CLOCK.has(name)) return [0];
  if (EVENTS.has(name)) {
    // Native IPC invoke handlers intentionally return a promise: Electron observes it.
    return name === 'handle' || name === 'handleOnce' ? [] : [1];
  }
  if (WATCH.has(name)) return [1, 2];
  return [];
}

function isThenable({ checker, type }) {
  if (type.isUnion()) return type.types.some(type => isThenable({ checker, type }));
  return checker.getPropertyOfType(type, 'then') !== undefined;
}

function hasEscapingThrow({ callback, sourceCode }) {
  const check = node => {
    if (!node) return false;
    if (node.type === 'ThrowStatement') return true;
    if (node.type === 'TryStatement' && node.handler) {
      // Throws from the protected body are caught. A throw in its catch or finally still escapes.
      return check(node.handler.body) || check(node.finalizer);
    }
    if (/Function/.test(node.type) || node.type === 'ClassExpression') return false;
    return (sourceCode.visitorKeys[node.type] ?? []).some(key => [node[key]].flat().some(check));
  };
  return check(callback.body);
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { detached: 'This callback can fail after its entry point has returned. Supervise its work at the registration boundary.' },
  },
  create(context) {
    const { sourceCode } = context;
    const { program, esTreeNodeToTSNodeMap } = sourceCode.parserServices;
    const checker = program.getTypeChecker();
    return {
      CallExpression(node) {
        for (const index of callbackIndexes(node.callee)) {
          const callback = node.arguments[index];
          if (!callback) continue;
          const type = checker.getTypeAtLocation(esTreeNodeToTSNodeMap.get(callback));
          const returnsPromise = type.getCallSignatures().some(signature => isThenable({ checker, type: signature.getReturnType() }));
          if (returnsPromise || hasEscapingThrow({ callback, sourceCode })) context.report({ node: callback, messageId: 'detached' });
        }
      },
    };
  },
};
