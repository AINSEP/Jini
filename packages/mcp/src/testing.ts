import assert from 'node:assert/strict';
import { readCommandInputRecovery } from '@jini-ai/core';
import { META_TOOLS, scriptedCall } from './server/command-meta.js';
import { CommandRefusal } from './server/command-refusal.js';
import { createCommandSurface, type CommandSurfaceHost } from './server/command-surface.js';

type Awaitable<T> = T | Promise<T>;

type CommandSearchCase = { readonly phrase: string; readonly expectedId: string };
type CommandSearchEvidence = CommandSearchCase & { readonly rank: number | null; readonly ids: readonly string[] };

/** Count cases found at ranks 1, 3 and 5 using the caller's ranked search. Adapt explicit no-matches
 * to empty hit arrays, and let transport failures reject so they cannot be mistaken for misses. */
export async function scoreCommandSearch({ cases, search }: {
  readonly cases: readonly CommandSearchCase[];
  readonly search: (required: { query: string }, options: { limit: 5 }) => Awaitable<readonly { readonly id: string }[]>;
}) {
  const evidence: CommandSearchEvidence[] = [];
  let top1 = 0, top3 = 0, top5 = 0;
  for (const { phrase, expectedId } of cases) {
    const hits = await search({ query: phrase }, { limit: 5 });
    assert.ok(Array.isArray(hits), 'Command search must return an array of hits.');
    const ids = Array.from(hits, (hit: unknown) => {
      const { id } = asRecord(hit, 'Command search hit');
      assert.ok(typeof id === 'string' && id.length > 0, 'Each command search hit must have a non-empty string id.');
      return id;
    });
    const position = ids.indexOf(expectedId) + 1;
    if (position === 1) top1++;
    if (position > 0 && position <= 3) top3++;
    if (position > 0 && position <= 5) top5++;
    evidence.push({ phrase, expectedId, rank: position || null, ids });
  }
  return { total: evidence.length, top1, top3, top5, cases: evidence };
}

function visibleToolIds(ids: readonly string[]): Set<string> {
  assert.ok(ids.length > 0, 'The visible tool roster must not be empty.');
  const visible = new Set<string>();
  for (const id of ids) {
    assert.ok(typeof id === 'string' && id.trim().length > 0, 'Visible tool IDs must be nonblank strings.');
    assert.ok(!visible.has(id), 'Visible tool IDs must be unique.');
    visible.add(id);
  }
  return visible;
}

function distinctSearchCases(cases: readonly CommandSearchCase[], visible: ReadonlySet<string>) {
  const phrases = new Map<string, Set<string>>();
  const distinct: CommandSearchCase[] = [];
  for (const entry of cases) {
    const { phrase, expectedId } = entry;
    assert.ok(typeof phrase === 'string' && phrase.trim().length > 0, 'Search case phrases must be nonblank strings.');
    assert.ok(visible.has(expectedId), 'Each expected tool ID must be in the visible roster.');
    const seen = phrases.get(expectedId) ?? new Set<string>();
    if (seen.has(phrase)) continue;
    seen.add(phrase);
    phrases.set(expectedId, seen);
    distinct.push(entry);
  }
  return { distinct, authored: phrases };
}

/** Check an entire principal-scoped roster against authored searches without invoking tools. */
export async function checkToolFindability({ visibleIds, cases, search }: {
  visibleIds: readonly string[];
  cases: readonly { phrase: string; expectedId: string }[];
  search: Parameters<typeof scoreCommandSearch>[0]['search'];
}): Promise<{ missingCases: string[]; unreachable: string[]; unexpectedIds: string[] }> {
  const visible = visibleToolIds(visibleIds);
  const { distinct, authored } = distinctSearchCases(cases, visible);
  const evidence = await scoreCommandSearch({ cases: distinct, search });
  const reached = new Set(evidence.cases
    .filter(({ rank }) => rank !== null && rank <= 5)
    .map(({ expectedId }) => expectedId));
  const unexpected = new Set(evidence.cases.flatMap(({ ids }) => ids.filter(id => !visible.has(id))));
  return {
    missingCases: [...visible].filter(id => !authored.has(id)).sort(),
    unreachable: [...authored.keys()].filter(id => !reached.has(id)).sort(),
    unexpectedIds: [...unexpected].sort(),
  };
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
type FixtureCall<Ctx> = (
  request: CommandSurfaceFixtureRequest, options: { readonly context: Ctx },
) => Awaitable<CommandSurfaceFixtureResult>;

export interface CommandSurfaceUnderTest<Ctx = undefined> {
  readonly tools: readonly FixtureTool[];
  readonly call: FixtureCall<Ctx>;
}

export interface CommandSurfaceFixtureMount<Ctx = undefined> {
  readonly listTools: () => Awaitable<readonly FixtureTool[] | { readonly tools: readonly FixtureTool[] }>;
  readonly call: FixtureCall<Ctx>;
}

export type MountCommandSurfaceFixture<Ctx = undefined> = (fixture: CommandSurfaceFixture<Ctx>) => Awaitable<CommandSurfaceFixtureMount<Ctx>>;
type Dispatch<Ctx> = Parameters<CommandSurfaceHost<Ctx>['dispatch']>[0];

export interface CommandSurfaceFixture<Ctx = undefined> {
  readonly host: CommandSurfaceHost<Ctx>;
  readonly context: Ctx;
  readonly dispatches: readonly Dispatch<Ctx>[];
}

const READ = 'fixture.read';
const WRITE = 'fixture.write';
const DENIED = 'fixture.denied';
const HIDDEN = 'fixture.hidden';
const REFUSAL = 'fixture.refusal';
const BATCH = 'fixture.batch';
const UNAVAILABLE = 'fixture.unavailable';
const BAD_EXAMPLE = 'fixture.bad-example';
const HIDDEN_FIELD = 'privateFixtureField';
const REFUSAL_CODE = 'fixture_refusal';
const REFUSAL_MESSAGE = 'The fixture refuses to open this record.';
const REFUSAL_ACTION = 'Ask the fixture owner for access.';

function fixtureRead() {
  return { id: READ,
    purpose: 'Read a published fixture record by ID.',
    description:
      'Read a fixture record in the command-surface test harness.\n' +
      'Use when: Testing read-only command discovery, schema recovery, and execution against an admitted fixture record.\n' +
      "Don't use when: You want to test write gating (use fixture.write), structured refusals (use fixture.refusal), or partial batch outcomes (use fixture.batch).\n" +
      'Arguments: recordId (required string, e.g. fixture-record) and limit (required integer, e.g. 1). No extra properties allowed.\n' +
      'Returns: { observed: \'fixture.read\' }.\n' +
      'Side effects: None — read-only; appends the call to the fixture dispatch log.\n' +
      'Fails when: Invalid or missing recordId/limit or unexpected properties trigger `[jini:invalid_command_arguments]` recovery; wrong context fails host admission.\n' +
      'Keywords: fixture record, read fixture, test command\n' +
      'Example requests: "Read a published fixture record.", "Fetch the test fixture record with limit 1."',
    keywords: ['fixture', 'record', 'read', 'test'],
    readOnly: true,
    input: { type: 'object', properties: { recordId: { type: 'string' }, limit: { type: 'integer' } },
      required: ['recordId', 'limit'], additionalProperties: false },
    example: { recordId: 'fixture-record', limit: 1 }, usageNotes: 'Choose a published fixture record ID.' };
}

function fixtureCommands() {
  const read = fixtureRead();
  return [
    read,
    { ...read, id: WRITE,
      purpose: 'Write a fixture record through the regular command gateway.',
      description:
        'Write a fixture record in the command-surface test harness.\n' +
        'Use when: Testing non-read-only command execution through the regular execute gateway or verifying that the readonly gateway refuses writes.\n' +
        "Don't use when: You want a read-only fixture lookup — use fixture.read instead. To test batch partial failure, use fixture.batch.\n" +
        'Arguments: recordId (required string) and limit (required integer). No extra properties allowed.\n' +
        'Returns: { observed: \'fixture.write\' }.\n' +
        'Side effects: Appends the write call to the fixture dispatch log (readOnly: false); changes no real storage.\n' +
        'Fails when: Called through the read-only gateway (refused), given invalid arguments (`[jini:invalid_command_arguments]`), or called with a mismatched context.\n' +
        'Keywords: fixture record, write fixture, mutate test\n' +
        'Example requests: "Write to a fixture record.", "Update the test fixture record."',
      keywords: ['fixture', 'record', 'write', 'mutate'],
      readOnly: false },
    { ...read, id: DENIED,
      purpose: 'Attempt to read an admission-denied fixture record.',
      description:
        'Read an admitted-only fixture record that the fixture host admission hook always denies.\n' +
        'Use when: Verifying that host admission vetoes block execution for a denied command.\n' +
        "Don't use when: You want an admitted read — use fixture.read instead. To test an unavailable schema, use fixture.unavailable.\n" +
        'Arguments: recordId (required string) and limit (required integer).\n' +
        'Returns: Never succeeds under the default fixture host because admit() rejects fixture.denied.\n' +
        'Side effects: None — rejected before dispatch, so nothing is added to the dispatch log.\n' +
        'Fails when: Always fails host admission veto on the default fixture host (`isError: true`).\n' +
        'Keywords: fixture record, denied fixture, admission veto\n' +
        'Example requests: "Try reading the admission-denied fixture record.", "Test host admission denial on a fixture."',
      keywords: ['fixture', 'record', 'denied', 'admission'] },
    { ...read, id: REFUSAL,
      purpose: 'Request a fixture record that always returns a structured CommandRefusal.',
      description:
        'Request a refused fixture record to test structured CommandRefusal handling.\n' +
        'Use when: Verifying that a thrown CommandRefusal preserves code, message, and userAction in tool output.\n' +
        "Don't use when: You want a successful fixture read — use fixture.read instead. To test admission denial before dispatch, use fixture.denied.\n" +
        'Arguments: recordId (required string) and limit (required integer).\n' +
        'Returns: Never succeeds; always fails with structured refusal details { code: \'fixture_refusal\', message, userAction }.\n' +
        'Side effects: Appends the call to the fixture dispatch log before throwing CommandRefusal.\n' +
        'Fails when: Always throws CommandRefusal (`fixture_refusal`: `The fixture refuses to open this record.`), or fails `[jini:invalid_command_arguments]` on invalid input.\n' +
        'Keywords: fixture record, refusal fixture, command refusal\n' +
        'Example requests: "Request the refused fixture record.", "Test a structured refusal on a fixture."',
      keywords: ['fixture', 'record', 'refusal', 'error'] },
    { ...read, id: BATCH,
      purpose: 'Read a batch of fixture records with a partial-failure outcome.',
      description:
        'Read a batch of fixture records returning one succeeded item and one failed item.\n' +
        'Use when: Testing partial-failure batch error wrapping and per-item evidence preservation.\n' +
        "Don't use when: You want a single successful fixture read — use fixture.read instead. To test a CommandRefusal, use fixture.refusal.\n" +
        'Arguments: recordId (required string) and limit (required integer).\n' +
        'Returns: { batch: true, results: [{ index: 0, ok: true, result: \'fixture-opened\' }, { index: 1, ok: false, error: \'fixture-not-found\' }] } wrapped as an error with outcome `partial_failure`.\n' +
        'Side effects: Appends the call to the fixture dispatch log; modifies no external state.\n' +
        'Fails when: Reports `isError: true` with `outcome: \'partial_failure\'` because item 1 returns `fixture-not-found`, or fails `[jini:invalid_command_arguments]` on invalid input.\n' +
        'Keywords: fixture record, batch fixture, partial failure\n' +
        'Example requests: "Read a batch of fixture records.", "Test partial failure across multiple fixture items."',
      keywords: ['fixture', 'record', 'batch', 'partial'] },
    { id: UNAVAILABLE,
      purpose: 'Represent a fixture record command with an unreadable input schema.',
      description:
        'Read an unavailable fixture record whose declared input schema is invalid.\n' +
        'Use when: Verifying that commands with unreadable input schemas are excluded from search and marked unavailable.\n' +
        "Don't use when: You want a callable fixture command — use fixture.read instead. To test an invalid example on a valid schema, use fixture.bad-example.\n" +
        'Arguments: Declares an invalid non-schema input value (\'not an input schema\'), so no valid call contract exists.\n' +
        'Returns: Never executes; excluded from catalog search and reported in snapshot unavailable diagnostics.\n' +
        'Side effects: None — never dispatched.\n' +
        'Fails when: Snapshot preparation rejects its input schema (`Command "fixture.unavailable" is unavailable because its input schema could not be read.`).\n' +
        'Keywords: fixture record, unavailable fixture, broken schema\n' +
        'Example requests: "Check how an unavailable fixture command is handled.", "Inspect the fixture with a bad schema."',
      keywords: ['fixture', 'record', 'unavailable', 'schema'],
      input: 'not an input schema' },
    { ...read, id: BAD_EXAMPLE,
      purpose: 'Read a fixture record whose authored example is invalid while execution remains valid.',
      description:
        'Read a fixture record with an invalid authored example to verify examples do not block execution.\n' +
        'Use when: Testing that describe omits an invalid inputExample while valid calls still search and execute normally.\n' +
        "Don't use when: You need a valid recovery example returned on error — use fixture.read instead. To test a broken schema, use fixture.unavailable.\n" +
        'Arguments: recordId (required enum \'fixture-record\') and limit (required integer). Authored example omits limit and is dropped by describe.\n' +
        'Returns: { observed: \'fixture.bad-example\' }.\n' +
        'Side effects: None — read-only; appends valid calls to the fixture dispatch log.\n' +
        'Fails when: Missing/invalid recordId or limit triggers `[jini:invalid_command_arguments]`; wrong context fails host admission.\n' +
        'Keywords: fixture record, bad example, invalid example\n' +
        'Example requests: "Read the fixture record that has an invalid example.", "Call the bad-example fixture record with valid inputs."',
      keywords: ['fixture', 'record', 'bad-example', 'example'],
      input: { ...read.input, properties: { ...read.input.properties, recordId: { enum: ['fixture-record'] } } },
      example: { recordId: 'fixture-record' } },
    { ...read, id: HIDDEN,
      purpose: 'Represent an unadmitted private fixture record hidden from discovery.',
      description:
        'Read a private fixture record that must never appear in search, describe, or execution responses.\n' +
        'Use when: Verifying that unadmitted commands and their schema contracts are completely hidden and indistinguishable from absent commands.\n' +
        "Don't use when: You want a publicly discoverable fixture read — use fixture.read instead.\n" +
        'Arguments: Requires a private string field defined only on the hidden schema.\n' +
        'Returns: Never succeeds under the default fixture host because admit() denies fixture.hidden.\n' +
        'Side effects: None — rejected before dispatch; never enters the dispatch log.\n' +
        'Fails when: Always refused identically to an absent command (`isError: true`) without leaking its input schema.\n' +
        'Keywords: fixture record, hidden fixture, private command\n' +
        'Example requests: "Verify the hidden fixture record cannot be discovered.", "Check that a private fixture is refused."',
      keywords: ['fixture', 'record', 'hidden', 'private'],
      input: { type: 'object', properties: { [HIDDEN_FIELD]: { type: 'string' } }, required: [HIDDEN_FIELD] },
      example: { [HIDDEN_FIELD]: 'fixture-private-example' } },
  ];
}

function batchResults() {
  return [{ index: 0, ok: true, result: 'fixture-opened' }, { index: 1, ok: false, error: 'fixture-not-found' }];
}

/** Create isolated fixture commands, an adapter, and its per-fixture dispatch log. */
export function createCommandSurfaceFixture(): CommandSurfaceFixture;
export function createCommandSurfaceFixture<Ctx>(required: { readonly context: Ctx }): CommandSurfaceFixture<Ctx>;
export function createCommandSurfaceFixture<Ctx>(required?: { readonly context: Ctx }): CommandSurfaceFixture | CommandSurfaceFixture<Ctx> {
  return required === undefined ? createFixture(undefined) : createFixture(required.context);
}

function createFixture<Ctx>(context: Ctx): CommandSurfaceFixture<Ctx> {
  const dispatches: Dispatch<Ctx>[] = [];
  const commands = fixtureCommands();
  return { context, dispatches, host: {
    commands,
    admit: ({ toolId, context: supplied }) => ![DENIED, HIDDEN].includes(toolId) && Object.is(supplied, context),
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
  assert.ok(!hits.some(hit => hit.id === UNAVAILABLE), 'Fixture search listed an unavailable command.');
  assert.ok(hits.some(hit => hit.id === BAD_EXAMPLE), 'Fixture search omitted the command with an invalid example.');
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

async function assertInvalidExampleDoesNotGateCommand(call: Invoke) {
  const describe = await call({ name: META_TOOLS.describe, input: { id: BAD_EXAMPLE } });
  assertSuccess(describe, 'Fixture describe for the command with an invalid example');
  const contract = asRecord(readJson(textOf(describe), 'Fixture bad-example describe'), 'Fixture bad-example describe');
  assert.equal(contract.id, BAD_EXAMPLE);
  assert.ok(!('inputExample' in contract), 'Fixture describe must omit the invalid example without replacing it.');
  const result = await call(readonlyCall(BAD_EXAMPLE, fixtureRead().example));
  assertSuccess(result, 'Valid fixture call to the command with an invalid example');
  assert.deepEqual(readJson(textOf(result), 'Fixture bad-example call'), { observed: BAD_EXAMPLE });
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

type DispatchLog = { readonly dispatches: readonly { readonly toolId: string }[] };

function assertDispatches(fixture: DispatchLog, start: number, expected: string[]) {
  assert.deepEqual(fixture.dispatches.slice(start).map(({ toolId }) => toolId), expected,
    'Fixture host dispatches must match admitted, valid calls only.');
}

function readonlyCall(toolId: string, input: Record<string, unknown>) {
  return { ...scriptedCall(toolId, input), name: META_TOOLS.executeReadonly };
}

async function assertRead(call: Invoke, observed: DispatchLog, start: number) {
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

async function assertCanonicalTools(mount: Pick<CommandSurfaceFixtureMount, 'listTools'>) {
  const listed = await mount.listTools();
  const names = ('tools' in listed ? listed.tools : listed).map(({ name }) => name);
  assert.deepEqual(names.sort(), Object.values(META_TOOLS).sort(), 'The startup list must contain only the canonical meta tools.');
}

async function checkFixture<Ctx>(mount: CommandSurfaceFixtureMount<Ctx>, fixture: CommandSurfaceFixture<Ctx>) {
  await assertCanonicalTools(mount);
  const { context } = fixture;
  const call: Invoke = request => mount.call(request, { context });
  const start = fixture.dispatches.length;
  await assertSearch(call);
  await assertRead(call, fixture, start);
  // Keep describe after the first execute to catch mounts that require a discovery round trip.
  await assertDescribe(call);
  await assertInvalidExampleDoesNotGateCommand(call);
  await assertExecution(call);
  assertDispatches(fixture, start, [READ, BAD_EXAMPLE, WRITE, REFUSAL, BATCH]);
}

type AppSurface<Ctx> = CommandSurfaceUnderTest<Ctx> | CommandSurfaceFixtureMount<Ctx>;
type FixtureOptions<Ctx> = { readonly fixture: CommandSurfaceFixture<Ctx> };

function asMount<Ctx>(surface: AppSurface<Ctx>): CommandSurfaceFixtureMount<Ctx> {
  return 'listTools' in surface ? surface : {
    listTools: () => surface.tools, call: (request, ctx) => surface.call(request, ctx),
  };
}

async function checkDefaultFixture(factory?: MountCommandSurfaceFixture) {
  const fixture = createCommandSurfaceFixture();
  const mount = factory === undefined ? asMount(createCommandSurface(fixture.host)) : await factory(fixture);
  await checkFixture(mount, fixture);
}

/**
 * Assert the standard command behavior against an in-process surface or a mounted transport.
 * Configure a pre-mounted surface with `createCommandSurfaceFixture().host`. Pass the same
 * fixture in `options` to also check exact dispatch counts. A mount factory is given an isolated
 * fixture and must wire its host, so dispatch counts are checked automatically.
 *
 * With no arguments, use an isolated in-process fixture. An application surface or mount without
 * a fixture still gets the same exact canonical tool list check.
 */
export function assertCommandSurface(): Promise<void>;
export function assertCommandSurface(subject: MountCommandSurfaceFixture): Promise<void>;
export function assertCommandSurface<Ctx>(subject: AppSurface<Ctx>): Promise<void>;
export function assertCommandSurface<Ctx>(subject: MountCommandSurfaceFixture<NoInfer<Ctx>>, options: FixtureOptions<Ctx>): Promise<void>;
export function assertCommandSurface<Ctx>(subject: AppSurface<NoInfer<Ctx>>, options: FixtureOptions<Ctx>): Promise<void>;
export async function assertCommandSurface<Ctx>(
  ...args: [] | [AppSurface<Ctx> | MountCommandSurfaceFixture] |
    [AppSurface<Ctx> | MountCommandSurfaceFixture<Ctx>, FixtureOptions<Ctx>]
): Promise<void> {
  if (args.length === 0) return checkDefaultFixture();
  if (args.length === 1) {
    const [subject] = args;
    if (typeof subject === 'function') return checkDefaultFixture(subject);
    return assertCanonicalTools(asMount(subject));
  }
  const [subject, { fixture }] = args;
  const mount = typeof subject === 'function' ? await subject(fixture) : asMount(subject);
  return checkFixture(mount, fixture);
}
