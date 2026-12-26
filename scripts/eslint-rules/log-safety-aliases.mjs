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

function expressionCategory(node) {
  if (errorText(node)) return 'error-text';
  if (errorName.test(name(node))) return 'raw-error';
  if (node?.type !== 'CallExpression') return undefined;
  const helper = name(node.callee);
  if (helper === 'describeErrorForLog' || helper === 'errorClassLabel') return undefined;
  if (!node.arguments.some(argument => errorName.test(name(argument)))) return undefined;
  return helper === 'String' ? 'error-format' : 'error-helper';
}

function aliasCategory(definition) {
  const { id, init } = definition.node;
  if (id.type !== 'Identifier') return destructuredText(definition) ? 'error-text' : undefined;
  if (init?.type !== 'ObjectExpression') return expressionCategory(init);
  if (rawObject(init)) return 'raw-error';
  return init.properties.some(property => errorText(property.value)) ? 'error-text' : undefined;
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

function isPropertyKey(node) {
  return node.parent.type === 'Property' && node.parent.value !== node;
}

/** Follow local const aliases so evaluating a log argument separately keeps it visible. */
export function aliasVisitors(context, reviewed, { textSink, storedField, rawProperties }) {
  function checkStored(node) {
    if (isPropertyKey(node)) return;
    const definition = constDefinition(context.sourceCode, node);
    // A record passed as a unit is not itself a stored message. Its own fields are checked separately.
    if (!definition || definition.node.init?.type === 'ObjectExpression') return;
    const category = aliasCategory(definition);
    if (category === 'error-text' || category === 'error-format') reportAlias(context, reviewed, node, 'stored-error-text');
  }
  function checkRawProperty(node) {
    if (isPropertyKey(node) || errorName.test(node.name)) return;
    if (resolvedCategory(context.sourceCode, node) === 'raw-error') reportAlias(context, reviewed, node, 'raw-error');
  }
  return {
    [`${textSink} > Identifier`](node) {
      if (!node.parent.arguments.includes(node)) return;
      const category = resolvedCategory(context.sourceCode, node);
      if (category === 'raw-error' && (!isLogArgument(node) || errorName.test(node.name))) return;
      if (category) reportAlias(context, reviewed, node, category);
    },
    [`${textSink} :matches(Property, TemplateLiteral, BinaryExpression[operator='+']) > Identifier`](node) {
      if (isPropertyKey(node)) return;
      const category = resolvedCategory(context.sourceCode, node);
      if (category === 'raw-error' && (node.parent.type === 'Property' || errorName.test(node.name))) return;
      if (category) reportAlias(context, reviewed, node, category);
    },
    ...Object.fromEntries(rawProperties.map(selector => [`${selector} > Identifier`, checkRawProperty])),
    [`Property[key.name=${storedField}] > Identifier`]: checkStored,
    [`AssignmentExpression[left.property.name=${storedField}] > Identifier.right`]: checkStored,
  };
}
