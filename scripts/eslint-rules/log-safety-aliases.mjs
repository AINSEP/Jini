import { binding, forwardsStreamFailure } from './log-safety-stream.mjs';

const errorName = /^(e|err|error|cause|reason|ex|exc|exception|[A-Za-z]+Error|[A-Za-z]+Err)$/;
const textProperty = /^(message|stack)$/;
const logMethod = /^(log|info|warn|error|debug|trace)$/;

function name(node) {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'MemberExpression' && !node.computed) return node.property.name;
  return undefined;
}

function constDefinition(sourceCode, argument) {
  const variable = binding(sourceCode, argument);
  if (variable?.defs.length !== 1) return undefined;
  const [definition] = variable.defs;
  if (definition.type !== 'Variable' || definition.parent.kind !== 'const') return undefined;
  return definition;
}

function destructuredText(definition) {
  const { id, init } = definition.node;
  if (id.type !== 'ObjectPattern' || !errorName.test(name(init))) return false;
  return id.properties.some(property =>
    property.type === 'Property' && !property.computed &&
    property.value === definition.name && textProperty.test(name(property.key)));
}

function rawObject(node) {
  return node?.type === 'ObjectExpression' && node.properties.some(property =>
    property.type === 'Property' && errorName.test(name(property.value)));
}

function errorText(node) {
  return node?.type === 'MemberExpression' && textProperty.test(name(node)) && errorName.test(name(node.object));
}

function aliasCategory(definition) {
  const { id, init } = definition.node;
  if (destructuredText(definition) || errorText(init)) return 'error-text';
  if (id.type !== 'Identifier') return undefined;
  if (rawObject(init) || errorName.test(name(init))) return 'raw-error';
  return undefined;
}

function isLogArgument(node) {
  const call = node.parent;
  if (call.type !== 'CallExpression' || !call.arguments.includes(node)) return false;
  const calleeName = name(call.callee);
  if (call.callee.type === 'Identifier' && calleeName === 'error') return false;
  return logMethod.test(calleeName);
}

function reportAlias(context, reviewed, node, category) {
  if (reviewed.get(node.loc.start.line) === category) return;
  if (category === 'raw-error' && forwardsStreamFailure(context.sourceCode, node)) return;
  context.report({ node, message: `log-safety/${category}: route the failure through describeErrorForLog or the Logger error bag.` });
}

function resolvedCategory(sourceCode, node) {
  const definition = constDefinition(sourceCode, node);
  return definition && aliasCategory(definition);
}

function followsTextAlias(sourceCode, node) {
  if (node.parent.type === 'Property' && node.parent.value !== node) return false;
  return resolvedCategory(sourceCode, node) === 'error-text';
}

/** Follow local const aliases so evaluating a log argument separately keeps it visible. */
export function aliasVisitors(context, reviewed, { textSink, storedField }) {
  return {
    Identifier(node) {
      if (!isLogArgument(node) || errorName.test(node.name)) return;
      const category = resolvedCategory(context.sourceCode, node);
      if (category) reportAlias(context, reviewed, node, category);
    },
    [`${textSink} :matches(Property, TemplateLiteral) > Identifier`](node) {
      if (followsTextAlias(context.sourceCode, node)) reportAlias(context, reviewed, node, 'error-text');
    },
    [`Property[key.name=${storedField}] > Identifier`](node) {
      if (followsTextAlias(context.sourceCode, node)) reportAlias(context, reviewed, node, 'stored-error-text');
    },
  };
}
