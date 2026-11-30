/** Static review leads, never a test-quality verdict or a replacement for mutation checks. */
import { createHash } from 'node:crypto';
import ts from 'typescript';

type LocatedScope = { scope: string[]; line: number };
type Assertion = LocatedScope & { expression: string };
type Restriction = LocatedScope & { mode: string };
type Inventory = { tests: LocatedScope[]; assertions: Assertion[]; restrictions: Restriction[] };
export type AssertionReview = {
  file: string;
  before: { registrations: number; assertions: number };
  after: { registrations: number; assertions: number };
  removedAssertions: Assertion[];
  removedTests: LocatedScope[];
  newRestrictions: Restriction[];
};
const printer = ts.createPrinter({ removeComments: true });
const restrictedModes = new Set(['skip', 'todo', 'only', 'fails', 'skipIf', 'runIf']);

function calleeDetails({ node, modes = [] }: { node: ts.Node; modes?: string[] }): { name: string; modes: string[] } {
  if (ts.isIdentifier(node)) return { name: node.text, modes };
  if (ts.isPropertyAccessExpression(node)) return calleeDetails({ node: node.expression, modes: [...modes, node.name.text] });
  if (ts.isCallExpression(node)) return calleeDetails({ node: node.expression, modes });
  if (ts.isTaggedTemplateExpression(node)) return calleeDetails({ node: node.tag, modes });
  return { name: '', modes };
}

function registration({ node, source }: { node: ts.CallExpression; source: ts.SourceFile }) {
  const title = node.arguments[0];
  if (!title) return undefined;
  if (!ts.isStringLiteralLike(title) && !ts.isTemplateExpression(title)) return undefined;
  const callee = calleeDetails({ node: node.expression });
  if (!['it', 'test', 'describe'].includes(callee.name)) return undefined;
  return { ...callee, title: ts.isStringLiteralLike(title) ? title.text : printer.printNode(ts.EmitHint.Expression, title, source) };
}

function isAssertion({ node }: { node: ts.CallExpression }): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  let receiver: ts.Expression = node.expression.expression;
  while (ts.isPropertyAccessExpression(receiver)) receiver = receiver.expression;
  // Only the matcher is counted: expect(), expect.any() and expect.assertions() are not checks.
  return ts.isCallExpression(receiver) && ts.isIdentifier(receiver.expression) && receiver.expression.text === 'expect';
}

function inventory({ file, text }: { file: string; text: string }): Inventory {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const result: Inventory = { tests: [], assertions: [], restrictions: [] };
  function visit({ node, scope }: { node: ts.Node; scope: string[] }): void {
    let nested = scope;
    if (ts.isCallExpression(node)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      const registered = registration({ node, source });
      if (registered) {
        nested = [...scope, registered.title];
        if (registered.name !== 'describe') result.tests.push({ scope: nested, line });
        for (const mode of registered.modes.filter(mode => restrictedModes.has(mode))) {
          result.restrictions.push({ scope: nested, mode, line });
        }
      }
      if (isAssertion({ node })) result.assertions.push({
        scope, line, expression: printer.printNode(ts.EmitHint.Expression, node, source),
      });
    }
    ts.forEachChild(node, child => visit({ node: child, scope: nested }));
  }
  visit({ node: source, scope: [] });
  return result;
}

function signature({ item }: { item: LocatedScope & { expression?: string; mode?: string } }): string {
  return JSON.stringify([item.scope, item.expression, item.mode]);
}

function unmatched<T extends LocatedScope>({ previous, current }: { previous: T[]; current: T[] }): T[] {
  const remaining = new Map<string, number>();
  for (const item of current) {
    const key = signature({ item });
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  // A multiset matters when identical assertions occur twice in one test or helper.
  return previous.filter(item => {
    const key = signature({ item }), count = remaining.get(key) ?? 0;
    if (!count) return true;
    remaining.set(key, count - 1);
    return false;
  });
}

export function compareTestAssertions({ file, before, after }: { file: string; before: string; after: string }): AssertionReview {
  const prior = inventory({ file, text: before }), current = inventory({ file, text: after });
  return {
    file,
    before: { registrations: prior.tests.length, assertions: prior.assertions.length },
    after: { registrations: current.tests.length, assertions: current.assertions.length },
    removedAssertions: unmatched({ previous: prior.assertions, current: current.assertions }),
    removedTests: unmatched({ previous: prior.tests, current: current.tests }),
    newRestrictions: unmatched({ previous: current.restrictions, current: prior.restrictions }),
  };
}

export function selectAssertionReviewSample({ files }: { files: AssertionReview[] }): { required: string[]; sampled: string[] } {
  const required = files.filter(file => file.removedAssertions.length || file.removedTests.length || file.newRestrictions.length)
    .map(file => file.file).sort();
  const requiredSet = new Set(required);
  const rest = files.filter(file => !requiredSet.has(file.file)).map(file => ({
    file: file.file, hash: createHash('sha256').update(file.file).digest('hex'),
  })).sort((a, b) => a.hash.localeCompare(b.hash) || a.file.localeCompare(b.file));
  return { required, sampled: rest.slice(0, Math.ceil(rest.length / 10)).map(item => item.file).sort() };
}
