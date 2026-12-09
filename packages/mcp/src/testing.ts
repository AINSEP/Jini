import assert from 'node:assert/strict';
import { readCommandInputRecovery } from '@jini-ai/core';
import { META_TOOLS, scriptedCall } from './server/command-meta.js';
import { CommandRefusal } from './server/command-refusal.js';
import type { CommandSurfaceHost } from './server/command-surface.js';

type Awaitable<T> = T | Promise<T>;

export interface CommandSurfaceFixtureContext {
  readonly principalId: string;
}

export interface CommandSurfaceFixtureRequest {
  readonly name: string;
  readonly input?: Record<string, unknown>;
}

export interface CommandSurfaceFixtureResult {
  readonly content: string | readonly { readonly type: string; readonly text?: string }[];
  readonly isError?: boolean | undefined;
  readonly structuredContent?: unknown;
}

type FixtureTool = { readonly name: string };
type FixtureCall = (
  request: CommandSurfaceFixtureRequest, options: { readonly context: CommandSurfaceFixtureContext },
) => Awaitable<CommandSurfaceFixtureResult>;

export interface CommandSurfaceUnderTest {
  readonly tools: readonly FixtureTool[];
  readonly call: FixtureCall;
}

export interface CommandSurfaceFixtureMount {
  readonly listTools: () => Awaitable<readonly FixtureTool[] | { readonly tools: readonly FixtureTool[] }>;
  readonly call: FixtureCall;
}

export type MountCommandSurfaceFixture = (fixture: CommandSurfaceFixture) => Awaitable<CommandSurfaceFixtureMount>;
type Dispatch = Parameters<CommandSurfaceHost<CommandSurfaceFixtureContext>['dispatch']>[0];

export interface CommandSurfaceFixture {
  readonly host: CommandSurfaceHost<CommandSurfaceFixtureContext>;
  readonly context: CommandSurfaceFixtureContext;
  readonly dispatches: readonly Dispatch[];
}

const READ = 'fixture.read';
const WRITE = 'fixture.write';
const DENIED = 'fixture.denied';
const HIDDEN = 'fixture.hidden';
const REFUSAL = 'fixture.refusal';
const BATCH = 'fixture.batch';
const HIDDEN_FIELD = 'privateFixtureField';
const REFUSAL_CODE = 'fixture_refusal';
const REFUSAL_MESSAGE = 'The fixture refuses to open this record.';
const REFUSAL_ACTION = 'Ask the fixture owner for access.';

function fixtureRead() {
  return { id: READ, description: 'Read a fixture record', readOnly: true,
    input: { type: 'object', properties: { recordId: { type: 'string' }, limit: { type: 'integer' } },
      required: ['recordId', 'limit'], additionalProperties: false },
    example: { recordId: 'fixture-record', limit: 1 }, usageNotes: 'Choose a published fixture record ID.' };
}

function fixtureCommands() {
  const read = fixtureRead();
  return [
    read,
    { ...read, id: WRITE, description: 'Write a fixture record', readOnly: false },
    { ...read, id: DENIED, description: 'Read an admitted-only fixture record' },
    { ...read, id: REFUSAL, description: 'Request a refused fixture record' },
    { ...read, id: BATCH, description: 'Read a batch of fixture records' },
    { ...read, id: HIDDEN, description: 'Read a private fixture record',
      input: { type: 'object', properties: { [HIDDEN_FIELD]: { type: 'string' } }, required: [HIDDEN_FIELD] },
      example: { [HIDDEN_FIELD]: 'fixture-private-example' } },
  ];
}

function batchResults() {
  return [{ index: 0, ok: true, result: 'fixture-opened' }, { index: 1, ok: false, error: 'fixture-not-found' }];
}

/** Create isolated fixture commands, an adapter, and its per-fixture dispatch log. */
export function createCommandSurfaceFixture(): CommandSurfaceFixture {
  const dispatches: Dispatch[] = [];
  const commands = fixtureCommands();
  const context = { principalId: 'fixture-caller' };
  return { context, dispatches, host: {
    commands,
    admit: ({ toolId, context: caller }) => ![DENIED, HIDDEN].includes(toolId) && caller.principalId === context.principalId,
    dispatch(call) {
      dispatches.push(call);
      if (call.toolId === REFUSAL) throw new CommandRefusal({
        code: REFUSAL_CODE, message: REFUSAL_MESSAGE, userAction: REFUSAL_ACTION,
      });
      if (call.toolId === BATCH) return { batch: true, results: batchResults() };
      return { observed: call.toolId };
    },
  } };
}

function textOf({ content }: CommandSurfaceFixtureResult): string {
  return typeof content === 'string' ? content : content.find(block => block.type === 'text')?.text ?? '';
}

function readJson(text: string, what: string): unknown {
  try { return JSON.parse(text); }
  catch (cause) { throw new Error(`${what} must be model-visible JSON.`, { cause }); }
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), `${what} must be an object.`);
  return value as Record<string, unknown>;
}

function assertSuccess(result: CommandSurfaceFixtureResult, what: string) {
  assert.notEqual(result.isError, true, `${what} unexpectedly failed: ${textOf(result)}`);
}

function assertNoHiddenContract(result: CommandSurfaceFixtureResult, what: string) {
  assert.ok(!JSON.stringify(result).includes(HIDDEN_FIELD), `${what} leaked the hidden command contract.`);
}

type Invoke = (request: CommandSurfaceFixtureRequest) => Awaitable<CommandSurfaceFixtureResult>;

async function assertSearch(call: Invoke) {
  const search = await call({ name: META_TOOLS.search, input: { query: 'fixture record' } });
  assertSuccess(search, 'Fixture search');
  const hits = readJson(textOf(search), 'Fixture search');
  assert.ok(Array.isArray(hits), 'Fixture search must return a list of hits.');
  const readHit = asRecord(hits.find(hit => hit.id === READ), 'Fixture read search hit');
  assert.ok(typeof readHit.inputSignature === 'string' && readHit.inputSignature.includes('recordId'),
    'Fixture read search hit must have an inputSignature showing required input.');
  assert.ok(!('inputSchema' in readHit), 'Fixture search must stay schema-free.');
  assert.ok(!hits.some(hit => hit.id === HIDDEN), 'Fixture search disclosed the hidden command.');
  assertNoHiddenContract(search, 'Fixture search');
}

async function assertDescribe(call: Invoke) {
  const describe = await call({ name: META_TOOLS.describe, input: { id: READ } });
  assertSuccess(describe, 'Fixture read describe');
  assertReadContract(asRecord(readJson(textOf(describe), 'Fixture read describe'), 'Fixture read describe'));

  const hidden = await call({ name: META_TOOLS.describe, input: { id: HIDDEN } });
  assert.equal(hidden.isError, true, 'Fixture hidden describe must refuse discovery.');
  assertNoHiddenContract(hidden, 'Fixture hidden describe');
  assert.deepEqual(hidden, await call({ name: META_TOOLS.describe, input: { id: 'fixture.absent' } }),
    'Fixture describe must not distinguish hidden and absent commands.');
}

function assertReadContract(contract: Record<string, unknown>) {
  const { input, example, usageNotes } = fixtureRead();
  assert.equal(contract.id, READ, 'Expected the fixture read contract.');
  assert.deepEqual(contract.inputSchema, input, 'Fixture read contract must include the input schema.');
  assert.deepEqual(contract.inputExample, example, 'Fixture read contract must include the validated example.');
  assert.equal(contract.usageNotes, usageNotes, 'Fixture read contract must include its usage notes.');
}

function recoveryOf(result: CommandSurfaceFixtureResult) {
  assert.equal(result.isError, true, 'Invalid fixture input must return a recovery error.');
  const text = textOf(result);
  assert.ok(text.startsWith('[jini:invalid_command_arguments]'), 'Fixture recovery must be visible in model text.');
  const recovery = readCommandInputRecovery({ value: readJson(text.slice(text.indexOf('\n') + 1), 'Fixture recovery') });
  assert.ok(recovery, 'Fixture recovery must include its command contract and field issues.');
  if (result.structuredContent !== undefined) {
    assert.deepEqual(result.structuredContent, recovery, 'Fixture recovery text and structured content must agree.');
  }
  return recovery;
}

function assertRecovery(result: CommandSurfaceFixtureResult) {
  const { command, issues } = recoveryOf(result);
  assertReadContract(command);
  const byPath = Object.fromEntries(issues.map(({ path, ...issue }) => [path, issue]));
  assert.deepEqual(byPath, {
    '/recordId': { kind: 'missing', schema: { type: 'string' } },
    '/limit': { kind: 'wrong_type', schema: { type: 'integer' } },
    '/unexpected': { kind: 'unknown', schema: { additionalProperties: false } },
  }, 'Fixture recovery must identify the missing, wrong-type, and unknown input fields.');
  assert.ok(command.inputExample, 'Fixture recovery must have a retryable example.');
  return command.inputExample;
}

function assertDispatches(fixture: CommandSurfaceFixture | undefined, start: number, expected: string[]) {
  if (fixture === undefined) return;
  assert.deepEqual(fixture.dispatches.slice(start).map(({ toolId }) => toolId), expected,
    'Fixture host dispatches must match admitted, valid calls only.');
}

function readonlyCall(toolId: string, input: Record<string, unknown>) {
  return { ...scriptedCall(toolId, input), name: META_TOOLS.executeReadonly };
}

async function assertRead(call: Invoke, observed: CommandSurfaceFixture | undefined, start: number) {
  const invalid = await call(scriptedCall(READ, { limit: 'wrong', unexpected: true }));
  const example = assertRecovery(invalid);
  assertDispatches(observed, start, []);
  const read = await call(readonlyCall(READ, example));
  assertSuccess(read, 'Fixture read retry using the recovery example');
  assert.deepEqual(readJson(textOf(read), 'Fixture read retry'), { observed: READ });
  assertDispatches(observed, start, [READ]);
}

function assertRefusal(refusal: CommandSurfaceFixtureResult) {
  assert.equal(refusal.isError, true, 'A thrown fixture CommandRefusal must produce a tool error.');
  assert.ok(textOf(refusal).includes(REFUSAL_MESSAGE), 'The fixture CommandRefusal message must reach the model.');
  assert.ok(textOf(refusal).includes(REFUSAL_ACTION), 'The fixture CommandRefusal user action must reach the model.');
  if (refusal.structuredContent !== undefined) {
    assert.deepEqual(refusal.structuredContent, { code: REFUSAL_CODE, message: REFUSAL_MESSAGE, userAction: REFUSAL_ACTION },
      'The fixture CommandRefusal must preserve structured refusal details.');
  }
}

async function assertExecution(call: Invoke) {
  const { example } = fixtureRead();
  const readOnlyWrite = await call(readonlyCall(WRITE, example));
  assert.equal(readOnlyWrite.isError, true, 'Readonly fixture gateway must refuse writes.');
  const write = await call(scriptedCall(WRITE, example));
  assertSuccess(write, 'Fixture write through the regular gateway');
  assert.deepEqual(readJson(textOf(write), 'Fixture write'), { observed: WRITE });
  const denied = await call(scriptedCall(DENIED, example));
  assert.equal(denied.isError, true, 'The fixture host admission veto must be honored.');
  const hidden = await call(scriptedCall(HIDDEN, {}));
  assert.equal(hidden.isError, true, 'The fixture hidden command must not execute.');
  assertNoHiddenContract(hidden, 'Fixture hidden execute');
  assertRefusal(await call(scriptedCall(REFUSAL, example)));
  const batch = await call(scriptedCall(BATCH, example));
  assert.equal(batch.isError, true, 'The fixture partial batch must be an error.');
  const evidence = asRecord(readJson(textOf(batch), 'Fixture partial batch'), 'Fixture partial batch');
  assert.equal(evidence.outcome, 'partial_failure', 'Fixture batch must report partial failure.');
  assert.deepEqual(evidence.results, batchResults(), 'Fixture partial batch must preserve per-item evidence.');
}

async function checkFixture(
  mount: CommandSurfaceFixtureMount, fixture: CommandSurfaceFixture, observed?: CommandSurfaceFixture,
) {
  const { context } = fixture;
  const listed = await mount.listTools();
  const names = ('tools' in listed ? listed.tools : listed).map(({ name }) => name);
  for (const name of Object.values(META_TOOLS)) assert.ok(names.includes(name), `Command surface must list ${name}.`);
  assert.ok(!names.includes(READ), 'Fixture command schemas must not be in the startup tool list.');
  const call: Invoke = request => mount.call(request, { context });
  const start = observed?.dispatches.length ?? 0;
  await assertSearch(call);
  await assertRead(call, observed, start);
  // Keep describe after the first execute to catch mounts that require a discovery round trip.
  await assertDescribe(call);
  await assertExecution(call);
  assertDispatches(observed, start, [READ, WRITE, REFUSAL, BATCH]);
}

/**
 * Assert the standard command behavior against an in-process surface or a mounted transport.
 * Configure a pre-mounted surface with `createCommandSurfaceFixture().host`. Pass the same
 * fixture in `options` to also check exact dispatch counts. A mount factory is given an isolated
 * fixture and must wire its host, so dispatch counts are checked automatically.
 */
export async function assertCommandSurface(
  surfaceOrMount: CommandSurfaceUnderTest | MountCommandSurfaceFixture,
  options: { readonly fixture?: CommandSurfaceFixture } = {},
): Promise<void> {
  const fixture = options.fixture ?? createCommandSurfaceFixture();
  if (typeof surfaceOrMount === 'function') {
    await checkFixture(await surfaceOrMount(fixture), fixture, fixture);
  } else {
    await checkFixture({ listTools: () => surfaceOrMount.tools, call: (request, ctx) => surfaceOrMount.call(request, ctx) },
      fixture, options.fixture);
  }
}
