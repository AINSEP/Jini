import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Guard the class across the toolkit, daemon route packs and assembled HTTP host.
// Parse calls so multiline logs and interpolated caught errors cannot evade a line scan.
const metadata = new Set([
  'context.method.toUpperCase()', 'context.path', 'context.correlationId', 'context.source',
  'context.runId', 'context.phase', 'context.pid', 'context.provider', 'context.operation',
  'source', 'logSource', 'runId', 'correlationId', 'routine.id', 'attempt.routine.id',
  "providerParam || 'unknown'", 'timeoutMs', 'signal', 'label',
]);

// `describeErrorForLog` is core's class-and-approved-code describer (never a message), the wave-B log
// policy; `redactSecrets` / `formatErrorForLog` are the older shared redactors.
const SAFE_DIAGNOSTICS: ReadonlySet<string> = new Set(['redactSecrets', 'formatErrorForLog', 'describeErrorForLog']);

/** The core `Logger` error bag: an object-first call on a `logger`-named receiver, the value under
 * `error`/`err`/`reason`/`cause` of its second argument. The host's sink describes it (see
 * `scripts/check-log-safety.mjs`, which enforces the same exemption), so the original may sit there. */
function isLoggerErrorBagProperty(property: ts.Node): boolean {
  if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return false;
  // The bag may be a conditional (`error === undefined ? {} : { error }`) or parenthesized.
  let bag: ts.Node = property.parent;
  while (ts.isConditionalExpression(bag.parent) || ts.isParenthesizedExpression(bag.parent)) bag = bag.parent;
  const call = bag.parent;
  if (!ts.isCallExpression(call) || call.arguments[1] !== bag) return false;
  if (!/(?:^|\.)(?:\w*[lL]ogger)\.(?:error|warn|log|info)$/.test(call.expression.getText())) return false;
  return ts.isObjectLiteralExpression(call.arguments[0] ?? property) && ['error', 'err', 'reason', 'cause'].includes(property.name.getText());
}

/** A fixed label, or a template whose interpolations are all metadata. */
function isSafeLabel(arg: ts.Node, file: ts.SourceFile): boolean {
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return true;
  return ts.isTemplateExpression(arg) && arg.templateSpans.every(span => metadata.has(span.expression.getText(file)));
}

/** The core `Logger` form `logger.x({ message: <label> }, { error })`, which the server shutdown path uses:
 * the message object holds only a safe label and the second argument only the error bag the host sink
 * describes (the exemption `isLoggerErrorBagProperty` and `scripts/check-log-safety.mjs` already grant).
 * A message built from other values (a peer-chosen name) is safe once it passed a shared redactor. */
function isLoggerRecordArg(arg: ts.Expression, index: number, file: ts.SourceFile): boolean {
  if (!ts.isObjectLiteralExpression(arg)) return false;
  if (index === 1) return arg.properties.every(isLoggerErrorBagProperty);
  return index === 0 && arg.properties.every(property =>
    ts.isPropertyAssignment(property) && property.name.getText(file) === 'message'
    && (isSafeLabel(property.initializer, file) || isSafeDiagnostic(property.initializer)));
}

function rawErrorLogs(source: string): string[] {
  // The AST matcher requires this contiguous receiver and method spelling in the original text.
  if (!/(?:console|logger)\.(?:error|warn|log)/.test(source)) return [];
  const file = ts.createSourceFile('boundary.ts', source, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /^(?:console|logger)\.(?:error|warn|log)$/.test(node.expression.getText(file))) {
      const viaLogger = node.expression.getText(file).startsWith('logger.');
      node.arguments.forEach((arg, index) => {
        if (ts.isCallExpression(arg) && SAFE_DIAGNOSTICS.has(arg.expression.getText(file))) return;
        if (viaLogger && isLoggerRecordArg(arg, index, file)) return;
        // A fixed label or metadata prefix is safe; exception values must pass the shared redactor.
        if (index > 0 || !isSafeLabel(arg, file)) violations.push(node.getText(file));
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return violations;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function isSafeDiagnostic(node: ts.Node): boolean {
  // Property names do not establish trust: error.pluginId can itself contain a credential.
  return ts.isCallExpression(node) && SAFE_DIAGNOSTICS.has(node.expression.getText());
}

function containsRawError(node: ts.Node, names: ReadonlySet<string>): boolean {
  if (isSafeDiagnostic(node)) return false;
  if (isLoggerErrorBagProperty(node)) return false;
  if (ts.isPropertyAssignment(node)) return containsRawError(node.initializer, names);
  if (ts.isConditionalExpression(node)) return containsRawError(node.whenTrue, names) || containsRawError(node.whenFalse, names);
  if (ts.isIdentifier(node) && names.has(node.text)) return true;
  return ts.forEachChild(node, child => containsRawError(child, names) || undefined) ?? false;
}

/** Promise rejection names are caller-chosen, just like catch-clause bindings. */
function collectRejectionNames(node: ts.Node, names: Set<string>): void {
  if (!ts.isCallExpression(node)) return;
  if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'catch') return;
  const handler = node.arguments[0];
  if (!handler) return;
  if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) return;
  for (const parameter of handler.parameters) if (ts.isIdentifier(parameter.name)) names.add(parameter.name.text);
}

function rawCaughtErrorLogs(source: string, fileName = 'boundary.ts'): string[] {
  if (!/(?:console|logger)\s*\./.test(source)) return [];
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const names = new Set(['err', 'error', 'failure', 'e', 'flashErr', 'cleanupError']);
  const collect = (node: ts.Node): void => {
    if (ts.isCatchClause(node) && node.variableDeclaration && ts.isIdentifier(node.variableDeclaration.name)) names.add(node.variableDeclaration.name.text);
    collectRejectionNames(node, names);
    ts.forEachChild(node, collect);
  };
  collect(file);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /(?:^|\.)(?:console|logger)\.(?:error|warn|log)$/.test(node.expression.getText(file)) &&
        node.arguments.some(arg => containsRawError(arg, names))) violations.push(node.getText(file));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return violations;
}

describe('HTTP exception logging class guard', () => {
  it.each([
    'console.error(err)',
    'console.error(failure)',
    'logger.error({ err })',
    'console.error(`failed ${error}`)',
    'console.error(`failed ${failure}`)',
    'console.error("failed", String(error))',
    'console.error("failed", context.error)',
    'try { work(); } catch (message) { console.error(`failed ${message}`); }',
    'logger.error({ message: `failed ${error}` }, { error })',
    'logger.error({ message: "failed", detail: error })',
    'logger.error({ message: "failed" }, { detail: error })',
    'console.error({ message: "failed" }, { error })',
  ])('rejects raw exception logging: %s', source => {
    expect(rawErrorLogs(source)).not.toEqual([]);
  });

  it("accepts the core Logger's labelled message with the error in its bag", () => {
    expect(rawErrorLogs('logger.error({ message: `[shutdown] closing ${label} failed` }, { error })')).toEqual([]);
    expect(rawErrorLogs('logger.error({ message: `[shutdown] did not settle within ${timeoutMs} ms` })')).toEqual([]);
  });

  it('accepts a logger message built from other values only when the shared redactor wraps it', () => {
    expect(rawErrorLogs('logger.warn({ message: redactSecrets({ input: `notice to ${message.sender} failed` }) })')).toEqual([]);
    expect(rawErrorLogs('logger.warn({ message: `notice to ${message.sender} failed` })')).not.toEqual([]);
    expect(rawErrorLogs('logger.warn({ message: redactPeer(`notice to ${message.sender} failed`) })')).not.toEqual([]);
    expect(rawErrorLogs('logger.warn({ message: redactSecrets({ input: name }), extra: name })')).not.toEqual([]);
  });

  it.each(['daemon', 'http-kit', 'server'])('requires the shared redactor at every exception log in %s', name => {
    const packages = fileURLToPath(new URL('../../../', import.meta.url));
    const violations = sources(join(packages, name, 'src')).flatMap(path =>
      rawErrorLogs(readFileSync(path, 'utf8')).map(call => `${path}: ${call}`));
    expect(violations).toEqual([]);
  }, 120_000);

  it.each([
    'try { work(); } catch (unexpected) { console.warn("failed", unexpected); }',
    'try { work(); } catch (error) { console.error(error.pluginId); }',
    'try { work(); } catch (error) { console.warn(error.widgetName); }',
    'promise.catch(reason => console.error(reason))',
    'promise.catch((rejection) => console.warn({ error: rejection }))',
    'promise.catch(function (problem) { console.error(problem); })',
    'try { work(); } catch (message) { console.error(`failed ${message}`); }',
    'logger.warn({ message: `failed ${messageOf(error)}` })',
    'deps.logger.warn({ message: "cleanup failed", error: cleanupError })',
    'console.error("host callback failed", failure.error)',
    'console.warn(`pool dropped: ${err.message}`)',
    'console.error("failed", error instanceof Error ? error.stack : String(error))',
  ])('rejects caught values across structured, JSX and callback logs: %s', source => {
    expect(rawCaughtErrorLogs(source)).not.toEqual([]);
  });

  it("accepts the core Logger's error bag and core's describer, and still rejects a raw error in its message", () => {
    expect(rawCaughtErrorLogs('deps.logger.warn({ message: "cleanup failed" }, { error: cleanupError })')).toEqual([]);
    expect(rawCaughtErrorLogs('logger.warn({ message }, error === undefined ? {} : { error })')).toEqual([]);
    expect(rawCaughtErrorLogs('console.error("failed", describeErrorForLog({ err }))')).toEqual([]);
    expect(rawErrorLogs('console.error("failed", describeErrorForLog({ err }))')).toEqual([]);
    // A console receiver, or the error outside the bag, is still a raw log.
    expect(rawCaughtErrorLogs('console.warn({ message: "failed" }, { error })')).not.toEqual([]);
    expect(rawCaughtErrorLogs('logger.warn({ message: `failed ${error}` }, { error })')).not.toEqual([]);
  });

  it('accepts shared redaction while retaining diagnostic labels', () => {
    expect(rawCaughtErrorLogs('logger.warn({ message: "failed" }, { error: redactSecrets({ input: inspect(error) }, { redactPii: false }) })')).toEqual([]);
    expect(rawCaughtErrorLogs('promise.catch(reason => console.error("failed", formatErrorForLog({ error: reason })))')).toEqual([]);
    // Only the host callback's explicit identity fields form the label; its error is formatted.
    expect(rawCaughtErrorLogs('const onError = ({ pluginId, widgetName, error }) => console.warn(`Plugin ${pluginId} widget ${widgetName} failed`, formatErrorForLog({ error }));')).toEqual([]);
  });

  it('checks caught errors in JSX callbacks', () => {
    expect(rawCaughtErrorLogs('const view = <button onClick={() => { try { save(); } catch (unexpected) { console.error("save failed", unexpected); } }} />;', 'view.tsx')).not.toEqual([]);
  });

  it.each(['core', 'cms', 'agent-runtime', 'mcp', 'db', 'chat', 'plugins', 'ui'])(
    'requires shared redaction for caught errors in %s', name => {
    const packages = fileURLToPath(new URL('../../../', import.meta.url));
    const violations = sources(join(packages, name, 'src')).flatMap(path =>
      rawCaughtErrorLogs(readFileSync(path, 'utf8'), path).map(call => `${path}: ${call}`));
    expect(violations).toEqual([]);
  }, 120_000);
});
