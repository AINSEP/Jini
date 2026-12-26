export function binding(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
  return undefined;
}

function isBuiltinReadableStream(sourceCode, callback) {
  const property = callback.parent;
  if (property?.type !== 'Property' || property.value !== callback || property.computed) return false;
  const name = property.key.name ?? property.key.value;
  if (name !== 'start' && name !== 'pull') return false;
  return isStreamSource(sourceCode, property.parent);
}

function isStreamSource(sourceCode, object) {
  const construct = object?.parent;
  if (construct?.type !== 'NewExpression' || construct.arguments[0] !== object) return false;
  const constructor = construct.callee;
  if (constructor.type !== 'Identifier' || constructor.name !== 'ReadableStream') return false;
  return !binding(sourceCode, constructor)?.defs.length;
}

function verifiedController(sourceCode, callee) {
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'error') return false;
  if (callee.object.type !== 'Identifier') return false;
  const controller = binding(sourceCode, callee.object);
  if (controller?.defs.length !== 1 || controller.references.some(reference => reference.isWrite())) return false;
  const [definition] = controller.defs;
  if (definition.type !== 'Parameter' || definition.node.params[0] !== definition.name) return false;
  return isBuiltinReadableStream(sourceCode, definition.node);
}

/** A stream controller's error() fails the stream for its reader without writing a log. */
export function forwardsStreamFailure(sourceCode, node) {
  // The closest call owns the error. A sink nested inside controller.error(...) remains a sink.
  const call = sourceCode.getAncestors(node).findLast(ancestor => ancestor.type === 'CallExpression');
  return call !== undefined && verifiedController(sourceCode, call.callee);
}
