/** Only owners of the native adapter get ambient network I/O. Keep named exceptions reviewable. */
const OWNERS = new Set([
  'packages/platform/src/http/guarded/transport.fetch.ts',
  'packages/platform/src/net/local-http-request.ts',
  'packages/platform/src/net/local-http-probe.ts',
  'packages/desktop-host/src/electron/electron-url-capture.ts',
  'packages/provider-plugins/src/observability-opentelemetry/opentelemetry.ts',
]);
const WEB_TRANSPORT = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource']);
const NATIVE_TRANSPORT = /^(?:(?:node:)?(?:https?|http2|net|tls|dgram)|undici)$/;
const NATIVE_ENTRY = new Set(['fetch', 'request', 'get', 'connect', 'createConnection', 'createSocket', 'WebSocket', 'Client']);
const AMBIENT_RECEIVER = new Set(['global', 'globalThis', 'window', 'self']);

function binding({ sourceCode, node, name }) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable) return variable.defs[0];
  }
  return undefined;
}

function importedTransport({ definition, property }) {
  if (definition?.type !== 'ImportBinding' || !NATIVE_TRANSPORT.test(definition.parent.source.value)) return false;
  if (property) return NATIVE_ENTRY.has(property);
  return NATIVE_ENTRY.has(definition.node.imported?.name);
}

function isAmbient({ callee, sourceCode }) {
  if (callee.type === 'Identifier') {
    const definition = binding({ sourceCode, node: callee, name: callee.name });
    return definition ? importedTransport({ definition }) : WEB_TRANSPORT.has(callee.name);
  }
  if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier') return false;
  const property = callee.computed ? callee.property.value : callee.property.name;
  const name = callee.object.name;
  const definition = binding({ sourceCode, node: callee, name });
  if (definition) return importedTransport({ definition, property });
  return AMBIENT_RECEIVER.has(name) && WEB_TRANSPORT.has(property);
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { ambient: 'Use an injected transport here. Ambient network access belongs to the owning platform adapter.' },
  },
  create(context) {
    const file = context.physicalFilename.replaceAll('\\', '/');
    if ([...OWNERS].some(owner => file === owner || file.endsWith(`/${owner}`))) return {};
    const check = node => {
      if (isAmbient({ callee: node.callee, sourceCode: context.sourceCode })) context.report({ node, messageId: 'ambient' });
    };
    return { CallExpression: check, NewExpression: check };
  },
};
