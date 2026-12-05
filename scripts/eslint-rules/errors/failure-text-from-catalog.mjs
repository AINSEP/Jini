/**
 * Error gate, rule 3: inside a `catch` (a clause, or an inline `.catch(handler)`), failure words do
 * not come from a string written on the spot.
 *
 * - Text passed to `res.status(5xx).json(...)`, to a `set*Error(...)` call or to `store.set(...)` is
 *   an error: an unexpected failure is described by the reporter (words + error ID), not by a fixed
 *   sentence with no record behind it.
 * - `new X("...")` thrown or built there without `{ cause }` is an error, unless the same catch hands
 *   the caught value to `reporter.record`, `reporter.describe`, a logger call or a named idiom. That
 *   exception is the deliberate "record privately, throw sanitised" shape (a cause can hold secrets).
 * - Precedence step 2: a pure-parse refusal (rule 1's test) satisfies the cause clause. Its only
 *   possible cause is a `SyntaxError` that quotes the input, so dropping it is the safe choice.
 *
 * "Text" is a string or template with words in it; a constant-token code (`VALIDATION_ERROR`) is not
 * text. Limits: a call nested in another function inside the catch is not followed; names are not
 * types (`store`, `reporter` and `logger` are recognised by name).
 */
import { createPureParseCheck, pureHelpersSchema } from './catch-reads-error.mjs';

const CODE_TOKEN = /^[A-Z][A-Z0-9_]{0,63}$/;
const IDIOMS = new Set(['observed', 'afterSettled', 'orFallback', 'orFallbackSync', 'bestEffort', 'absentWhen']);
const LOG_LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
/** Containers a text value sits in; a nested call owns its own arguments. */
const VALUE_KEYS = { ObjectExpression: ['properties'], Property: ['value'], ArrayExpression: ['elements'], ConditionalExpression: ['consequent', 'alternate'],
  LogicalExpression: ['left', 'right'], TSAsExpression: ['expression'], TSSatisfiesExpression: ['expression'], BinaryExpression: ['left', 'right'],
  SpreadElement: ['argument'], TemplateLiteral: ['expressions'] };

function isText(node) {
  if (node.type === 'Literal') return typeof node.value === 'string' && node.value.trim() !== '' && !CODE_TOKEN.test(node.value);
  return node.type === 'TemplateLiteral' && node.quasis.some(quasi => (quasi.value.cooked ?? '').trim() !== '');
}

function hasText(node) {
  if (!node) return false;
  return isText(node) || (VALUE_KEYS[node.type] ?? []).some(key => [node[key]].flat().some(hasText));
}

const memberName = node => (node?.type === 'MemberExpression' && !node.computed ? node.property.name : node?.type === 'Identifier' ? node.name : undefined);
const ownerName = callee => (callee.type === 'MemberExpression' ? memberName(callee.object) : undefined);

function isErrorStateSetter(node) {
  const name = memberName(node.callee);
  if (name === undefined) return false;
  return /^set\w*Error$/.test(name) || (name === 'set' && /^(store|\w+Store)$/.test(ownerName(node.callee) ?? ''));
}

function isResponseSink(node) {
  const name = memberName(node.callee);
  if (node.type === 'NewExpression') return name === 'Response';
  if (isErrorStateSetter(node)) return true;
  return ['json', 'send', 'end'].includes(name) && node.callee.type === 'MemberExpression'
    && (/^(res|response|Response)$/.test(ownerName(node.callee) ?? '') || statusCode(node) !== undefined);
}

function statusCode(node) {
  const receiver = node.callee.object;
  if (receiver?.type !== 'CallExpression' || memberName(receiver.callee) !== 'status') return undefined;
  const status = receiver.arguments[0];
  return status?.type === 'Literal' && typeof status.value === 'number' ? status.value : undefined;
}

function isExplicitServerFailure(node) {
  const status = statusCode(node);
  return status >= 500 && status <= 599;
}

function resolveBinding({ node, sourceCode }) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const binding = scope.set.get(node.name);
    if (binding) return binding;
  }
  return undefined;
}

function convertedValues(node) {
  if (node.type !== 'CallExpression') return [];
  const name = memberName(node.callee);
  if (name === 'String' && node.callee.type === 'Identifier') return node.arguments;
  if (name === 'stringify' && ownerName(node.callee) === 'JSON') return node.arguments;
  if (name === 'toString' && node.callee.type === 'MemberExpression') return [node.callee.object];
  return [];
}

function isRawCause({ node, sourceCode, handler }, seen = new Set()) {
  if (!node || seen.has(node)) return false;
  seen.add(node);
  const check = node => isRawCause({ node, sourceCode, handler }, seen);
  if (node.type === 'Identifier') {
    const binding = resolveBinding({ node, sourceCode });
    const definition = binding?.defs[0];
    if (definition?.node === handler || sourceCode.getDeclaredVariables(handler).includes(binding)) return true;
    if (definition?.type === 'Variable' && definition.parent.kind === 'const') return check(definition.node.init);
  }
  if (node.type === 'MemberExpression') return check(node.object);
  if (convertedValues(node).some(check)) return true;
  return (VALUE_KEYS[node.type] ?? []).some(key => [node[key]].flat().some(check));
}

function isFailedResult(argument) {
  if (argument?.type !== 'ObjectExpression') return false;
  return argument.properties.some(property => property.type === 'Property'
    && memberName(property.key) === 'ok' && property.value.type === 'Literal' && property.value.value === false);
}

/** A call that records the failure: `reporter.record` / `reporter.describe`, a logger level, or a named idiom. */
function isRecordingCall(node) {
  const name = memberName(node.callee);
  const owner = ownerName(node.callee) ?? '';
  if (IDIOMS.has(name)) return true;
  if ((name === 'record' || name === 'describe') && /reporter$/i.test(owner)) return true;
  return LOG_LEVELS.has(name) && /log(ger)?$/i.test(owner);
}

const hasCause = node => node.arguments.some(argument => argument.type === 'ObjectExpression'
  && argument.properties.some(property => property.type === 'Property' && memberName(property.key) === 'cause'));

/** The catch a node runs in: the nearest clause, or the inline handler of a `.catch(...)`. */
function enclosingCatch(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'CatchClause') return current;
    if (!FUNCTIONS.has(current.type)) continue;
    const call = current.parent;
    const isHandler = call?.type === 'CallExpression' && call.arguments[0] === current && memberName(call.callee) === 'catch' && call.callee.type === 'MemberExpression';
    return isHandler ? current : undefined;
  }
  return undefined;
}

export default {
  meta: {
    type: 'problem',
    schema: [{ type: 'object', additionalProperties: false, properties: { pureHelpers: pureHelpersSchema } }],
    messages: {
      serverText: 'A 5xx answer written in a catch. Describe the failure with the reporter (its words carry the error ID) instead of a fixed sentence.',
      stateText: 'Failure words written in a catch and put into state. Report the failure (notice with error ID and Copy details), or show a refusal\'s own sentence.',
      noCause: 'A new error built in a catch without { cause }. Pass the caught error as the cause, or hand it to the reporter, a logger or a named idiom before throwing sanitised words.',
      disclosure: 'A caught cause reaches a public failure sink. Project catalog copy and an incident reference instead.',
      unownedStatus: 'A 5xx answer in a catch has no failure body or owner. Classify the fault at the response boundary.',
    },
  },
  create(context) {
    const { sourceCode } = context;
    const pureParse = createPureParseCheck({ context });
    /** True when a recording call inside this catch receives the caught value. */
    const handsOver = handler => sourceCode.getDeclaredVariables(handler).some(variable => variable.references.some(reference => {
      for (let current = reference.identifier.parent; current && current !== handler; current = current.parent) {
        if (current.type === 'CallExpression' && isRecordingCall(current)) return true;
      }
      return false;
    }));
    const exposesCause = (handler, values) => values.some(node => isRawCause({ node, sourceCode, handler }));
    return {
      ImportDeclaration: pureParse.ImportDeclaration,
      CallExpression(node) {
        const handler = enclosingCatch(node);
        if (!handler) return;
        if (!isResponseSink(node)) return;
        if (exposesCause(handler, node.arguments)) context.report({ node, messageId: 'disclosure' });
        else if (isExplicitServerFailure(node) && node.arguments.some(hasText)) context.report({ node, messageId: 'serverText' });
        else if (isErrorStateSetter(node) && node.arguments.some(hasText)) context.report({ node, messageId: 'stateText' });
        else if (isExplicitServerFailure(node) && node.arguments.length === 0 && !handsOver(handler)) {
          context.report({ node, messageId: 'unownedStatus' });
        }
      },
      ReturnStatement(node) {
        const handler = enclosingCatch(node);
        if (handler && isFailedResult(node.argument) && exposesCause(handler, [node.argument])) context.report({ node, messageId: 'disclosure' });
      },
      NewExpression(node) {
        const handler = enclosingCatch(node);
        if (handler && isResponseSink(node) && exposesCause(handler, node.arguments)) context.report({ node, messageId: 'disclosure' });
        const thrownOrError = node.parent.type === 'ThrowStatement' || /Error$/.test(memberName(node.callee) ?? '');
        if (!thrownOrError || !node.arguments.some(hasText) || hasCause(node)) return;
        if (handler === undefined || pureParse.isPureParse({ handler }) || handsOver(handler)) return;
        context.report({ node, messageId: 'noCause' });
      },
    };
  },
};
