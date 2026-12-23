import { createNoopObservabilityPort } from '../../contracts/observability.js';
/**
 * @file The one incident path and its disclosure rule. The canaries are ordinary private prose, not
 * token shapes, because the rule under test is "redaction is not permission": no redactor recognises
 * a draft line or a customer note, so they must stay out of every caller-visible field by policy.
 */
import { describe, expect, test, vi } from 'vitest';
import { ClientFacingError } from '../../contracts/server/client-facing-error.js';
import { approveCause, type ApprovedCause } from '../approved-cause.js';
import { defineErrorScope } from '../bindings.js';
import { createErrorCatalog, type ErrorMatch } from '../catalog.js';
import { describeThrownValue } from '../incident-text.js';
import { INCIDENT_CAUSE_SENTENCE, type ErrorAudience } from '../disclosure.js';
import { createErrorReporter, describeActionFailureCopy, isIncidentId, NOOP_OPERATION_TRACKER, recordFailureCopy, recordFailureOutcome, runOperation, runTracedOperation, tryRecordFailureReference, UNAVAILABLE_ERROR_ID, type ErrorReporterPorts } from '../reporter.js';
import { defineErrorSentences } from '../sentences.js';
import { createFixedClock, createRecordingLogger, createRecordingReporter, createRecordingObservability, createSequenceIds } from '../testing.js';
import { errorGroupFacts, reportedErrorType } from '../error-group.js';

const ID = 'ERR-0123-4567-89AB-CDEF';
const NOW = '2026-02-21T12:00:00.000Z';
const STEP = 'Export site';
const OPERATION = 'site.export';
const trace = { traceId: 'test-trace', spanId: 'test-span' };
const tracker = createRecordingObservability().observability.trackOperation({ name: OPERATION });
const fallback = { message: 'The site export could not be completed.', action: 'Try the export again.' };
const CANARIES = [
  'Private draft body: Acme merger closes Friday',
  'customer memo: violet-unlisted-passphrase',
  'https://internal.example/reports?customer=acme-holdings&quarter=q3',
];

class MemberNotFoundError extends Error {}
class SealerError extends Error {}
class QuotaError extends Error {}
class StaffOnlyError extends Error {}
class StaffWorkspaceError extends Error {}
const catalog = createErrorCatalog({
  sentences: [defineErrorSentences({ domain: 'MEMBERS', codes: {
    MEMBERS_NOT_FOUND: { status: 404, retryable: false, message: 'That member does not exist.', action: 'Check the member list.', audience: 'anyone' },
    MEMBERS_QUOTA: { status: 429, retryable: true, message: 'You have used {used} of {limit} seats for {plan}.', action: 'Remove a member or upgrade.', audience: 'anyone' },
    MEMBERS_STAFF_ONLY: { status: 403, retryable: false, message: 'Only staff of the billing workspace may do this.', action: 'Ask an owner.', audience: 'authorized' },
    MEMBERS_STAFF_WORKSPACE: { status: 403, retryable: false, message: 'Workspace {workspace} is restricted to staff.', action: 'Ask an owner.', audience: 'authorized' },
  } })],
  scopes: [defineErrorScope({ scope: 'members', bindings: [
    { error: MemberNotFoundError, code: 'MEMBERS_NOT_FOUND', text: { mode: 'own-message' }, label: 'MemberNotFoundError' },
    { error: SealerError, code: 'MEMBERS_SEAL_FAILED', text: { mode: 'fixed', text: 'The member record could not be sealed.' } },
    { error: QuotaError, code: 'MEMBERS_QUOTA', text: { mode: 'sentence', params: () => ({ used: 12, limit: 10, plan: `team ${'x'.repeat(200)}` }) } },
    { error: StaffOnlyError, code: 'MEMBERS_STAFF_ONLY', text: { mode: 'own-message' } },
    { error: StaffWorkspaceError, code: 'MEMBERS_STAFF_WORKSPACE', text: { mode: 'sentence', params: () => ({ workspace: 'billing-emea' }) } },
  ] })],
});
const build = (optional: Parameters<typeof createRecordingReporter>[1] = {}) => createRecordingReporter({ ids: [ID, 'ERR-0000-0000-0000-0002'], iso: NOW }, { catalog, versions: { app: '4.2.0', jini: '0.7.2' }, ...optional });
const describeIncident = (error: unknown, optional: { audience?: ErrorAudience; approvedCause?: ApprovedCause } = {}) => {
  const built = build();
  return { ...built, described: built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, optional) };
};

describe('incident', () => {
  test('blank and absent exact secrets are omitted while standing and call secrets still reach the tracker adapter', () => {
    const built = build({ redaction: { exactSecrets: [undefined, '', 'standing-secret', null] } });
    const error = new Error('upstream refused standing-secret and call-secret');
    built.reporter.record({ error, step: STEP, operation: OPERATION, tracker }, {
      exactSecrets: ['call-secret', ''], attributes: { 'operation.kind': 'site.export' },
    });
    expect(built.reports).toEqual([{
      error,
      context: { operation: OPERATION, level: 'error', incidentId: ID, label: 'Error', trace,
        attributes: { 'operation.kind': 'site.export' }, exactSecrets: ['standing-secret', 'call-secret'] },
    }]);
    expect(built.entries).toHaveLength(1);
    expect(built.entries[0]!.meta!.attributes).toEqual({ 'operation.kind': 'site.export' });
    expect(String(built.entries[0]!.meta!.diagnostic)).not.toContain('standing-secret');
    expect(String(built.entries[0]!.meta!.diagnostic)).not.toContain('call-secret');
  });

  test('a custom-named error the reporter labels by its class reads as its own name', () => {
    const built = build();
    const error = Object.assign(new Error('refused'), { name: 'LedgerError' });
    built.reporter.record({ error, step: STEP, operation: OPERATION, tracker });
    const { label } = built.reports[0]!.context;
    expect(reportedErrorType({ error }, { label })).toBe('LedgerError');
    expect(errorGroupFacts({ error, operation: OPERATION, label }, { exactSecrets: [] }).type).toBe('LedgerError');
  });

  test('an unknown error gets one ID from the ID port, the time from the clock, one host record and one tracker report', () => {
    const original = Object.assign(new Error('disk is full', { cause: Object.assign(new Error('write failed'), { code: 'ENOSPC' }) }), { code: 'SQLITE_FULL' });
    const { described, entries, reports } = describeIncident(original);
    expect(described, 'incident words include the fallback message, action and ID').toEqual({ kind: 'incident', status: 500, error: { code: 'INTERNAL_ERROR', message: `${fallback.message} ${fallback.action} (error ${ID})`, requestId: ID } });
    expect(entries).toHaveLength(1);
    expect(entries[0], 'the host record keeps incident metadata').toMatchObject({ level: 'error', message: `[incident] ${STEP} failed (error ${ID})`,
      meta: { errorId: ID, step: STEP, label: 'Error(SQLITE_FULL)', causes: ['Error(ENOSPC)'], appVersion: '4.2.0', jiniVersion: '0.7.2', time: NOW } });
    expect(String(entries[0]!.meta!.diagnostic)).toContain('Error: disk is full');
    expect(reports).toHaveLength(1);
    expect(reports[0]!.context, 'the report carries operation, incident label and explicit trace').toEqual({ operation: OPERATION, level: 'error', incidentId: ID, label: 'Error(SQLITE_FULL)', trace });
    expect(reports[0]!.error).toBe(original);
  });

  test('record and describe both hand the tracker adapter the call\'s exact secrets, which no other report field carries', () => {
    const built = build();
    const error = new Error('upstream refused canary-secret');
    built.reporter.record({ error, step: STEP, operation: OPERATION, tracker }, { exactSecrets: ['canary-secret'] });
    built.reporter.describe({ error: new Error('again canary-secret'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { exactSecrets: ['canary-secret'] });
    expect(built.reports).toHaveLength(2);
    for (const report of built.reports) {
      expect(report.context.exactSecrets, 'the adapter needs the secret to blank it before export').toEqual(['canary-secret']);
      const { exactSecrets: _consumed, ...projected } = report.context;
      expect(JSON.stringify(projected), 'no other provider-bound field repeats the secret').not.toContain('canary-secret');
    }
    expect(JSON.stringify(built.entries), 'the host record never holds it').not.toContain('canary-secret');
  });

  test('the boundary may pass an ID it already minted; the ID port is then not asked', () => {
    const built = build();
    const described = built.reporter.describe({ error: new Error('x'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { errorId: 'ERR-AAAA-BBBB-CCCC-DDDD' });
    expect(described.error.requestId, 'the supplied ID is reused').toBe('ERR-AAAA-BBBB-CCCC-DDDD');
    expect(built.entries, 'an existing ID does not write another host record').toHaveLength(0);
    expect(built.reports, 'an existing ID does not send another report').toHaveLength(0);
    expect(built.reporter.record({ error: new Error('y'), step: STEP, operation: OPERATION }), 'describing an existing ID or refusal does not consume a new ID').toEqual({ errorId: ID });
  });

  test('the record keeps at most 30 stack lines and names at most three causes, nearest first', () => {
    const deep = new Error('top', { cause: new TypeError('one', { cause: new RangeError('two', { cause: new SyntaxError('three', { cause: new Error('four') }) }) }) });
    deep.stack = ['Error: top', ...Array.from({ length: 60 }, (_, index) => `    at frame${index}`)].join('\n');
    const { entries } = describeIncident(deep);
    expect(String(entries[0]!.meta!.diagnostic).split('\n')).toHaveLength(30);
    expect(entries[0]!.meta!.causes).toEqual(['TypeError', 'RangeError', 'SyntaxError']);
  });

  test('the logger gets only a redacted diagnostic and the report gets the original error and tracker IDs', () => {
    const built = build({ redaction: { exactSecrets: ['host-standing-secret'] } });
    const error = new Error('upstream said host-standing-secret and call-scoped-secret with Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345');
    const exactSecrets = ['call-scoped-secret'];
    built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { audience: 'authorized', exactSecrets });
    const operatorText = String(built.entries[0]!.meta!.diagnostic);
    expect(built.reports[0]!.error).toBe(error);
    expect(built.entries[0], 'the logger must never receive the original error').not.toHaveProperty('error');
    expect(built.reports[0]!.context, 'the report uses fixed operation, explicit tracker IDs and every exact secret the adapter must blank').toEqual({
      operation: OPERATION, level: 'error', incidentId: ID, label: 'Error', trace, exactSecrets: ['host-standing-secret', 'call-scoped-secret'],
    });
    for (const secret of ['host-standing-secret', 'call-scoped-secret', 'abcdefghijklmnopqrstuvwxyz012345']) expect(operatorText).not.toContain(secret);
    expect(operatorText).toContain('upstream said');
  });

  test('the host record masks contact details and keeps ids, times, ports and versions, while a reply can still name an address', () => {
    const built = build();
    const readable = 'request 3f2b9c1e-7a44-4b8e-9d10-5c6f7a8b9c0d at 2026-12-18T12:00:00.000Z (1797595200000) port 5432 v1.2.3';
    const error = new Error(`no mailbox for jane.roe@example.com, call 555-123-4567. ${readable}`);
    built.reporter.record({ error, step: 'Invite jane.roe@example.com', operation: OPERATION });
    const meta = built.entries[0]!.meta!;
    for (const written of [built.entries[0]!.message, String(meta.step), String(meta.diagnostic)]) {
      expect(written).not.toContain('jane.roe');
      expect(written).not.toContain('555-123-4567');
    }
    expect(String(meta.diagnostic)).toContain(readable);
    // An own-message refusal publishes the fallback words, so the reply's policy shows through a sentence.
    const addressed = createErrorCatalog({
      sentences: [defineErrorSentences({ domain: 'MEMBERS', codes: { MEMBERS_NOT_FOUND: { status: 404, retryable: false, message: 'No member for {given}.', action: 'Check the member list.', audience: 'anyone' } } })],
      scopes: [defineErrorScope({ scope: 'members', bindings: [{ error: MemberNotFoundError, code: 'MEMBERS_NOT_FOUND', text: { mode: 'sentence', params: ({ error: refused }) => ({ given: refused.message }) } }] })],
    });
    const replying = build({ catalog: addressed, redaction: { exactSecrets: ['host-standing-secret'] } });
    const reply = replying.reporter.describe({ error: new MemberNotFoundError('jane.roe@example.com host-standing-secret'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { audience: 'signed-in' });
    expect(reply.error.message).toContain('No member for jane.roe@example.com');
    expect(JSON.stringify(reply)).not.toContain('host-standing-secret');
  });

  test('a value that is not an Error is described from its own data: no getter, toJSON or inspector runs', () => {
    const calls: string[] = [];
    const thrown = {
      reason: 'upstream refused', nested: { attempts: 3, list: ['a', 7] },
      get owner(): string { calls.push('getter'); throw new Error('getter ran'); },
      toJSON(): unknown { calls.push('toJSON'); return {}; },
      [Symbol.for('nodejs.util.inspect.custom')](): string { calls.push('inspect'); return ''; },
      toString(): string { calls.push('toString'); return ''; },
    };
    const { described, entries } = describeIncident(thrown);
    expect(calls).toEqual([]);
    expect(described.kind).toBe('incident');
    expect(entries[0]!.meta).toMatchObject({ label: 'object', diagnostic: '{ reason: "upstream refused", nested: { attempts: 3, list: ["a", 7] }, owner: [getter], toJSON: [function], toString: [function] }' });
  });

  test('an Error with no stack is recorded by its message; one whose fields cannot be read is recorded as unreadable', () => {
    const bare = new Error('no stack here');
    bare.stack = '';
    expect(describeIncident(bare).entries[0]!.meta!.diagnostic).toBe('Error: no stack here');
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'stack', { get() { throw new Error('stack getter'); } });
    expect(describeIncident(hostile).entries[0]!.meta!.diagnostic).toBe('[unreadable]');
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(describeIncident(revoked.proxy).entries[0]!.meta!.diagnostic).toBe('[unreadable]');
  });

  test('a deep or wide thrown object is cut, not walked without bound', () => {
    const wide = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`k${index}`, index]));
    const text = String(describeIncident({ a: { b: { c: { d: 1 } } }, wide, fn: () => 1, sym: Symbol('s'), big: 10n, none: null }).entries[0]!.meta!.diagnostic);
    expect(text).toContain('a: { b: { c: [nested too deep] } }');
    expect(text).toContain('k19: 19, … }');
    expect(text).toContain('fn: [function], sym: [symbol], big: 10, none: null');
  });

  test.each([['a string', 'plain text thrown', 'plain text thrown'], ['undefined', undefined, 'undefined'], ['a number', 42, '42']])('%s can be thrown and is recorded', (_label, thrown, text) => {
    const { entries } = describeIncident(thrown);
    expect(entries[0]!.meta!.diagnostic).toBe(text);
  });
});

describe('never throws', () => {
  const ports = (): ErrorReporterPorts & { entries: ReturnType<typeof createRecordingLogger>['entries']; reports: ReturnType<typeof createRecordingObservability>['reports'] } => {
    const { logger, entries } = createRecordingLogger();
    const { observability, reports } = createRecordingObservability();
    return { ids: createSequenceIds({ ids: [ID] }), clock: createFixedClock({ iso: NOW }), logger, observability, catalog, versions: { app: '4.2.0', jini: '0.7.2' }, entries, reports };
  };
  const boom = (): never => { throw new Error('port down'); };
  let minted = 0;
  const randomHex = ({ bytes }: { bytes: number }): string => (++minted).toString(16).padStart(bytes * 2, '0');
  const run = (overrides: Partial<ErrorReporterPorts>) => {
    const base = ports();
    const described = createErrorReporter({ ...base, ...overrides }, { randomHex }).describe({ error: new Error('x'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { audience: 'signed-in' });
    return { described, entries: base.entries, reports: base.reports };
  };

  test('a throwing logger still answers and still reports to the tracker', () => {
    const { described, reports } = run({ logger: { warn: boom, error: boom } });
    expect(described.error, 'logger failure preserves fallback words and next action').toEqual({ code: 'INTERNAL_ERROR', message: `${fallback.message} ${fallback.action} (error ${ID})`, requestId: ID });
    expect(reports).toHaveLength(1);
  });

  test('a throwing tracker still answers, keeps the host record, and says the tracker copy is missing', () => {
    const { described, entries } = run({ observability: { reportError: boom } });
    expect(described.error.requestId).toBe(ID);
    expect(entries.map(entry => [entry.level, entry.message])).toEqual([
      ['error', `[incident] ${STEP} failed (error ${ID})`], ['warn', `[incident] the tracker did not accept the report for error ${ID}`]]);
  });

  test('a tracker whose promise rejects is observed, not left unhandled', async () => {
    const { entries } = run({ observability: { reportError: () => Promise.reject(new Error('tracker offline')) } });
    await Promise.resolve(); await Promise.resolve();
    expect(entries.map(entry => entry.message)).toContain(`[incident] the tracker did not accept the report for error ${ID}`);
  });

  test('a failing ID port puts one freshly minted ID in the words, the wire field and the record', () => {
    const { described, entries } = run({ ids: { newId: boom } });
    const errorId = entries[0]!.meta!.errorId;
    expect(errorId).toMatch(/^ERR-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
    expect(errorId).not.toBe(UNAVAILABLE_ERROR_ID);
    expect(described.error, 'ID-port failure preserves fallback words and next action').toMatchObject({ message: `${fallback.message} ${fallback.action} (error ${String(errorId)})`, requestId: errorId });
  });

  test('a failing ID port gives each failure its own reference', () => {
    const base = ports();
    const reporter = createErrorReporter({ ...base, ids: { newId: boom } }, { randomHex });
    const reference = () => tryRecordFailureReference({ error: new Error('x'), step: STEP, operation: OPERATION }, { reporter });
    const first = reference();
    const second = reference();
    expect(second).not.toBe(first);
    expect(base.entries.map(entry => entry.meta?.errorId)).toEqual([first, second]);
  });

  test.each([{ source: 'no', options: {} }, { source: 'a failing', options: { randomHex: boom } }])('with $source random source either, the record carries the stand-in ID and UI boundaries get no reference', ({ options }) => {
    const base = ports();
    const reporter = createErrorReporter({ ...base, ids: { newId: boom } }, options);
    expect(tryRecordFailureReference({ error: new Error('x'), step: STEP, operation: OPERATION }, { reporter })).toBeUndefined();
    expect(base.entries.map(entry => entry.meta?.errorId)).toEqual([UNAVAILABLE_ERROR_ID]);
  });

  test('a failing clock leaves the time out', () => {
    const { described, entries } = run({ clock: { nowMs: boom } });
    expect(described.failure?.time).toBeUndefined();
    expect(entries[0]!.meta).not.toHaveProperty('time');
  });

  test('a catalog whose lookup throws makes the failure an incident', () => {
    const { described } = run({ catalog: { ...catalog, match: boom } });
    expect(described.kind).toBe('incident');
  });

  test('a catalog whose vocabulary cannot be read leaves the built-in labels', () => {
    const { entries } = run({ catalog: { ...catalog, describerVocabulary: boom } });
    expect(entries[0]!.meta!.label).toBe('Error');
  });
});

describe('disclosure: redaction is not permission', () => {
  const visible = (error: unknown, optional: { audience?: ErrorAudience; approvedCause?: ApprovedCause } = {}): string => JSON.stringify(describeIncident(error, optional).described);
  const failing = (canary: string) => Object.assign(new Error(canary), { code: 'SQLITE_BUSY' });

  test.each(CANARIES)('private text in an error message reaches no caller without a matching approval: %s', canary => {
    const error = failing(canary);
    for (const audience of ['anonymous', 'signed-in', 'authorized'] as const) expect(visible(error, { audience })).not.toContain(canary);
    expect(visible(error)).not.toContain(canary);
    expect(visible(error, { audience: 'authorized', approvedCause: approveCause({ step: 'Import site', cause: error }) })).not.toContain(canary);
    expect(visible(error, { audience: 'signed-in', approvedCause: approveCause({ step: STEP, cause: error }) })).not.toContain(canary);
    expect(visible(error, { audience: 'anonymous', approvedCause: approveCause({ step: STEP, cause: error }) })).not.toContain(canary);
    expect(visible(error, { audience: 'authorized', approvedCause: { step: STEP, cause: error } as ApprovedCause })).not.toContain(canary);
    // The same text does reach the operator-only record, and the caller the operation's owner approved.
    expect(String(describeIncident(error).entries[0]!.meta!.diagnostic)).toContain(canary);
    expect(visible(error, { audience: 'authorized', approvedCause: approveCause({ step: STEP, cause: error }) })).toContain(canary);
  });

  test('anonymous: words and the ID only, no details block', () => {
    const { described } = describeIncident(failing(CANARIES[0]!));
    expect(described, 'incident words include the fallback message, action and ID').toEqual({ kind: 'incident', status: 500, error: { code: 'INTERNAL_ERROR', message: `${fallback.message} ${fallback.action} (error ${ID})`, requestId: ID } });
    expect(JSON.stringify(described)).not.toMatch(/4\.2\.0|0\.7\.2|Export site|SQLITE_BUSY/);
  });

  test('signed in: Copy details with the ID, step, versions, time and the fixed cause sentence; no class or code label', () => {
    const { described } = describeIncident(failing(CANARIES[0]!), { audience: 'signed-in' });
    expect(described.failure).toEqual({
      message: fallback.message, action: fallback.action, step: STEP, cause: INCIDENT_CAUSE_SENTENCE,
      errorId: ID, appVersion: '4.2.0', jiniVersion: '0.7.2', time: NOW,
      copyText: [`Message: ${fallback.message}`, `Next action: ${fallback.action}`, `Error ID: ${ID}`, `Step: ${STEP}`, `Cause: ${INCIDENT_CAUSE_SENTENCE}`,
        'App version: 4.2.0', 'Jini version: 0.7.2', `Time: ${NOW}`].join('\n'),
    });
    expect(described.error.message, 'signed-in incident words include the next action').toBe(`${fallback.message} ${fallback.action} (error ${ID})`);
    expect(JSON.stringify(described)).not.toContain('SQLITE_BUSY');
  });

  test('authorised for the operation: the cause also carries the listed class and code label, nothing else', () => {
    const { described } = describeIncident(failing(CANARIES[0]!), { audience: 'authorized' });
    expect(described.error.message, 'authorized incident words include the next action').toBe(`${fallback.message} ${fallback.action} (error ${ID})`);
    expect(described.failure?.cause).toBe(`${INCIDENT_CAUSE_SENTENCE} Failure class: Error(SQLITE_BUSY).`);
  });

  test('an approved cause for the same step replaces the fixed sentence, and is still redacted', () => {
    const cause = new Error(`${CANARIES[0]} with Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345`);
    const { described } = describeIncident(cause, { audience: 'authorized', approvedCause: approveCause({ step: STEP, cause }) });
    expect(described.failure?.cause).toContain(CANARIES[0]);
    expect(JSON.stringify(described)).not.toContain('abcdefghijklmnopqrstuvwxyz012345');
  });
});

describe('refusal', () => {
  test.each(['fixed', 'sentence'] as const)('an injected %s match without copy uses the boundary fallback without recording an incident', (mode) => {
    const error = new Error('private upstream text');
    const built = build({ catalog: { ...catalog, match: input => input.error === error && input.scope === 'members'
      ? { scope: 'members', code: 'MEMBERS_NOT_FOUND', mode } : undefined } });
    expect(built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }))
      .toEqual({ kind: 'refusal', status: 500, error: { code: 'MEMBERS_NOT_FOUND', message: fallback.message } });
    expect(built.entries).toEqual([]);
    expect(built.reports).toEqual([]);
  });

  test.each([undefined, {}])('a sentence with no parameters omits details rather than sending an empty object (%j)', (params) => {
    const match: ErrorMatch = {
      scope: 'members', code: 'MEMBERS_NOT_FOUND', mode: 'sentence',
      sentence: { status: 404, retryable: false, message: 'That member does not exist.', action: 'Check the member list.', audience: 'anyone' },
      ...(params === undefined ? {} : { params }),
    };
    const error = new Error('private text');
    const built = build({ catalog: { ...catalog, match: input => input.error === error && input.scope === 'members' ? match : undefined } });
    expect(built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }))
      .toEqual({ kind: 'refusal', status: 404, error: { code: 'MEMBERS_NOT_FOUND', retryable: false, message: 'That member does not exist.' } });
    expect(built.entries).toEqual([]);
    expect(built.reports).toEqual([]);
  });

  test('an own-message match carrying a canary message answers the fallback words', () => {
    const error = new MemberNotFoundError(CANARIES[0]!);
    const built = build({ catalog: { ...catalog, match: () => ({
      scope: 'members', code: 'MEMBERS_NOT_FOUND', mode: 'own-message', message: error.message,
    }) } });
    const described = built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback });
    expect(described.kind).toBe('refusal');
    expect(described.error).toEqual({ code: 'MEMBERS_NOT_FOUND', message: fallback.message });
    expect(built.entries).toEqual([]);
    expect(built.reports).toEqual([]);
  });

  test('a bound error answers its code and words, with no host record, no tracker report and no ID', () => {
    const built = build();
    const described = built.reporter.describe({ error: new MemberNotFoundError("member 'm-9' was not found"), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback });
    expect(described, 'own-message refusals publish fallback words').toEqual({ kind: 'refusal', status: 404, error: { code: 'MEMBERS_NOT_FOUND', retryable: false, message: fallback.message } });
    expect(built.entries).toEqual([]);
    expect(built.reports).toEqual([]);
    expect(built.reporter.record({ error: new Error('next'), step: STEP, operation: OPERATION }), 'describing an existing ID or refusal does not consume a new ID').toEqual({ errorId: ID });
  });

  test('the same error in a scope that does not bind it is an incident', () => {
    expect(build().reporter.describe({ error: new MemberNotFoundError('x'), step: STEP, operation: OPERATION, tracker, scope: 'pages', fallback }).kind, 'unbound errors remain incidents').toBe('incident');
  });

  test('a fixed text replaces the message; a code with no sentence takes its status from the generic table', () => {
    const described = build().reporter.describe({ error: new SealerError('plaintext: hunter2'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback });
    expect(described).toEqual({ kind: 'refusal', status: 500, error: { code: 'MEMBERS_SEAL_FAILED', message: 'The member record could not be sealed.' } });
  });

  test('a sentence is rendered in English and its values travel in details.params, each capped at 128 characters', () => {
    const described = build().reporter.describe({ error: new QuotaError('over'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback });
    const plan = `team ${'x'.repeat(200)}`.slice(0, 128);
    expect(described).toEqual({ kind: 'refusal', status: 429, error: { code: 'MEMBERS_QUOTA', retryable: true,
      message: `You have used 12 of 10 seats for ${plan}.`, details: { params: { used: 12, limit: 10, plan } } } });
  });

  test('a call-scoped exact secret in a sentence parameter is blanked', () => {
    const described = build().reporter.describe({ error: new QuotaError('over'), step: STEP,
      operation: OPERATION, tracker, scope: 'members', fallback }, { exactSecrets: ['team'] });
    expect(described.error.message, 'per-call secrets are redacted from rendered sentences').not.toContain('team');
    expect(described.error.details, 'per-call secrets are redacted from sentence parameters').toEqual({ params: {
      used: 12, limit: 10, plan: `[REDACTED:exact_secret] ${'x'.repeat(200)}`.slice(0, 128),
    } });
  });

  test("words a sentence reserves for authorised callers are replaced by the boundary's fallback words for everyone else", () => {
    const error = new StaffOnlyError('workspace billing-emea is restricted to staff');
    const wire = (audience: ErrorAudience) => build().reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { audience });
    expect(wire('anonymous')).toEqual({ kind: 'refusal', status: 403, error: { code: 'MEMBERS_STAFF_ONLY', retryable: false, message: fallback.message } });
    expect(wire('signed-in').error.message).toBe(fallback.message);
    expect(wire('authorized').error.message, 'own-message text is not published to authorized callers').toBe(fallback.message);
  });

  test('a sentence reserved for authorised callers is rendered with its params only for them; everyone else gets the fallback words and no params', () => {
    const error = new StaffWorkspaceError('workspace billing-emea is restricted to staff');
    const wire = (audience: ErrorAudience) => build().reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { audience });
    expect(wire('authorized'), 'authorized callers see the rendered sentence and its params').toEqual({ kind: 'refusal', status: 403, error: {
      code: 'MEMBERS_STAFF_WORKSPACE', retryable: false, message: 'Workspace billing-emea is restricted to staff.', details: { params: { workspace: 'billing-emea' } } } });
    for (const audience of ['anonymous', 'signed-in'] as const) {
      expect(wire(audience), `${audience} callers get only the fallback words`).toEqual({ kind: 'refusal', status: 403, error: { code: 'MEMBERS_STAFF_WORKSPACE', retryable: false, message: fallback.message } });
      expect(JSON.stringify(wire(audience)), `${audience} callers never see the reserved param`).not.toContain('billing-emea');
    }
  });

  test('an already-classified carrier is answered as built, with the catalog status when the code has a sentence', () => {
    const built = build();
    const carried = (code: string) => built.reporter.describe({ error: new ClientFacingError({ apiError: { code, message: 'chosen words' } }), step: STEP, operation: OPERATION, tracker, scope: 'pages', fallback });
    expect(carried('MEMBERS_NOT_FOUND')).toEqual({ kind: 'refusal', status: 404, error: { code: 'MEMBERS_NOT_FOUND', message: 'chosen words' } });
    expect(carried('RATE_LIMITED').status).toBe(429);
    expect(built.entries).toEqual([]);
  });
});

test('fixed failure copy keeps one incident reference when recording succeeds or throws', () => {
  const error = new Error(CANARIES[0]);
  const required = { error, step: STEP, operation: OPERATION, message: fallback.message };
  const record = vi.fn(() => ({ errorId: ID }));
  expect(recordFailureCopy(required, { reporter: { record } })).toBe(`${fallback.message} (error ${ID})`);
  expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: STEP, operation: OPERATION });
  const broken = vi.fn(() => { throw new Error(CANARIES[1]); });
  expect(recordFailureCopy(required, { reporter: { record: broken } })).toBe(fallback.message);
  expect(broken).toHaveBeenCalledOnce();
});

test('failure copy never shows the all-zero id: no reporter, a throwing one or a placeholder id gives the plain message', () => {
  const required = { error: new Error(CANARIES[0]), step: STEP, operation: OPERATION, message: fallback.message };
  expect(recordFailureCopy(required)).toBe(fallback.message);
  expect(recordFailureCopy(required, { reporter: { record: () => ({ errorId: UNAVAILABLE_ERROR_ID }) } })).toBe(fallback.message);
  expect(recordFailureCopy(required)).not.toContain(UNAVAILABLE_ERROR_ID);
});

test('recordFailureOutcome records once and hands back the copy with the same reference, so a boundary need not record again', () => {
  const required = { error: new Error(CANARIES[0]), step: STEP, operation: OPERATION, message: fallback.message };
  const record = vi.fn(() => ({ errorId: ID }));
  expect(recordFailureOutcome(required, { reporter: { record } })).toEqual({ copy: `${fallback.message} (error ${ID})`, reference: ID });
  expect(record).toHaveBeenCalledOnce();
  expect(recordFailureOutcome(required)).toEqual({ copy: fallback.message, reference: undefined });
});

test('action copy keeps the classified incident ID without an operation tracker', () => {
  const { reporter, reports, entries } = build();
  const describe = vi.fn<typeof reporter.describe>((required) => {
    const { kind, error, status } = reporter.describe(required);
    return { kind, error, status };
  });
  const record = vi.fn(reporter.record);
  const required = { error: new Error(CANARIES[0]), step: STEP, operation: OPERATION, message: fallback.message };
  expect(describeActionFailureCopy(required, { reporter: { describe, record } })).toBe(`${fallback.message} (error ${ID})`);
  expect(describe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tracker: NOOP_OPERATION_TRACKER }));
  expect(entries).toHaveLength(1);
  expect(reports.map(report => report.context)).toEqual([{ operation: OPERATION, level: 'error', incidentId: ID, label: 'Error' }]);
  expect(record).not.toHaveBeenCalled();
});

test('action copy uses the record ID and keeps plain copy when no usable ID was recorded', () => {
  const required = { error: new Error(CANARIES[0]), step: STEP, operation: OPERATION, message: fallback.message };
  const record = vi.fn().mockReturnValueOnce({ errorId: ID }).mockReturnValueOnce({ errorId: UNAVAILABLE_ERROR_ID })
    .mockImplementationOnce(() => { throw new Error(CANARIES[1]); });
  expect(describeActionFailureCopy(required, { reporter: { record } })).toBe(`${fallback.message} (error ${ID})`);
  expect(describeActionFailureCopy(required, { reporter: { record } })).toBe(fallback.message);
  expect(describeActionFailureCopy(required, { reporter: { record } })).toBe(fallback.message);
  expect(describeActionFailureCopy(required)).toBe(fallback.message);
  expect(record).toHaveBeenCalledTimes(3);
});

test('recognizes only a full incident ID, including lowercase hex from an upstream transport', () => {
  expect([ID, ID.toLowerCase(), UNAVAILABLE_ERROR_ID, `${ID}1`, `error ${ID}`, `${ID}\n`, 42].map(value => isIncidentId(value)))
    .toEqual([true, true, true, false, false, false, false]);
});

describe('record', () => {
  test('a failure nobody is shown gets a host record and a tracker report under one ID', () => {
    const built = build();
    expect(built.reporter.record({ error: new TypeError('cleanup failed'), step: 'Close export stream', operation: 'export.close' }), 'recording returns the one incident ID').toEqual({ errorId: ID });
    expect(built.entries.map(entry => [entry.level, entry.message])).toEqual([['error', `[incident] Close export stream failed (error ${ID})`]]);
    expect(built.reports.map(report => report.context), 'recording reports the fixed operation and incident tag').toEqual([{ operation: 'export.close', level: 'error', incidentId: ID, label: 'TypeError' }]);
  });

  test("tracker: 'skip' still writes the host record, at the asked level, and sends nothing to the tracker", () => {
    const built = build();
    const recorded = built.reporter.record({ error: new Error('rate limit reached'), step: 'Site assistant reply', operation: 'assistant.reply' }, { level: 'warning', tracker: 'skip', exactSecrets: ['visitor-token-123'] });
    expect(recorded).toEqual({ errorId: ID });
    expect(built.entries.map(entry => entry.level)).toEqual(['warn']);
    expect(built.reports).toEqual([]);
  });

  test('a warning that is reported reaches the tracker as a warning', () => {
    const built = build();
    built.reporter.record({ error: new Error('slow'), step: 'Probe', operation: 'probe.run' }, { level: 'warning' });
    expect(built.reports[0]!.context.level).toBe('warning');
  });
});

describe('one error object per occurrence', () => {
  test('the same error object recorded and then described keeps one ID, one host record and one tracker report', () => {
    const built = build();
    const occurrence = {};
    const error = new Error('tool failed');
    const recorded = built.reporter.record({ error, step: 'Run tool', operation: 'tool.call', tracker }, { occurrence });
    const described = built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { occurrence });
    expect(recorded).toEqual({ errorId: ID });
    expect(described.error.requestId, 'the second boundary answers with the first ID').toBe(ID);
    expect(built.entries).toHaveLength(1);
    expect(built.reports).toHaveLength(1);
  });

  test('describing the same error object twice writes once', () => {
    const built = build();
    const occurrence = {};
    const error = new Error('x');
    built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { occurrence });
    const again = built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { occurrence });
    expect(again.error.requestId).toBe(ID);
    expect([built.entries.length, built.reports.length]).toEqual([1, 1]);
  });

  test('independently created reporters each record the same error object', () => {
    const error = new Error('shared');
    const first = build();
    const second = build();
    first.reporter.record({ error, step: STEP, operation: OPERATION });
    second.reporter.record({ error, step: STEP, operation: OPERATION });
    expect([first.entries.length, second.entries.length, first.reports.length, second.reports.length]).toEqual([1, 1, 1, 1]);
  });

  test('a primitive thrown twice is two incidents with two IDs', () => {
    const built = build();
    const ids = ['disk full', 'disk full'].map(error => built.reporter.record({ error, step: STEP, operation: OPERATION }).errorId);
    expect(ids).toEqual([ID, 'ERR-0000-0000-0000-0002']);
    expect(built.entries).toHaveLength(2);
  });

  test('a refusal is still classified first, even for an error object this reporter already recorded', () => {
    const built = build();
    const error = new MemberNotFoundError('m-9');
    built.reporter.record({ error, step: STEP, operation: OPERATION });
    expect(built.reporter.describe({ error, step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }).kind).toBe('refusal');
  });
});

describe('incident attributes', () => {
  const offered = {
    'http.route': '/runs/:id', 'http.status_code': 500, 'http.url': '/runs/abc?x=1', 'long.label': 'a'.repeat(200),
    'not.a.number': Number.NaN, 'infinite': Number.POSITIVE_INFINITY, 'carries.call.secret': 'run-canary-secret', 'carries.standing.secret': 'k-standing-secret',
    'free text': 'ok', 'blank': '',
  };

  test('only short fixed-shape values without a known secret reach the host record and the tracker report', () => {
    const built = build({ redaction: { exactSecrets: ['standing-secret'] } });
    built.reporter.record({ error: new Error('x'), step: STEP, operation: OPERATION }, { attributes: offered, exactSecrets: ['canary-secret'] });
    const kept = { 'http.route': '/runs/:id', 'http.status_code': 500 };
    expect(built.entries[0]!.meta!.attributes).toEqual(kept);
    expect(built.reports[0]!.context.attributes).toEqual(kept);
  });

  test('a value of a recognised token shape fits the label pattern but is dropped by the redactor check', () => {
    const built = build();
    built.reporter.record({ error: new Error('x'), step: STEP, operation: OPERATION }, { attributes: { 'auth.token': `ghp_${'A1b2C3d4E5'.repeat(4).slice(0, 36)}`, 'tool.id': 'site.export' } });
    expect(built.reports[0]!.context.attributes).toEqual({ 'tool.id': 'site.export' });
  });

  test('describe forwards admitted attributes too', () => {
    const built = build();
    built.reporter.describe({ error: new Error('x'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback }, { attributes: { 'tool.id': 'site.export' } });
    expect(built.reports[0]!.context.attributes).toEqual({ 'tool.id': 'site.export' });
  });

  test('when nothing is admitted the attributes key is absent from both records', () => {
    const built = build();
    built.reporter.record({ error: new Error('x'), step: STEP, operation: OPERATION }, { attributes: { 'http.url': '/a?b=c' } });
    expect(built.entries[0]!.meta).not.toHaveProperty('attributes');
    expect(built.reports[0]!.context).not.toHaveProperty('attributes');
  });

  test('at most sixteen attributes are kept', () => {
    const built = build();
    const many = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`label.${index}`, index]));
    built.reporter.record({ error: new Error('x'), step: STEP, operation: OPERATION }, { attributes: many });
    expect(Object.keys(built.reports[0]!.context.attributes ?? {})).toHaveLength(16);
  });
});

describe('diagnostics ports failing together', () => {
  test('a throwing logger and a rejecting tracker still answer with the one ID and leave nothing unhandled', async () => {
    const { observability } = createRecordingObservability();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const reporter = createErrorReporter({ ids: createSequenceIds({ ids: [ID] }), clock: createFixedClock({ iso: NOW }), catalog, versions: { app: '4.2.0', jini: '0.7.2' },
      logger: { warn: () => { throw new Error('log down'); }, error: () => { throw new Error('log down'); } },
      observability: { ...observability, reportError: () => Promise.reject(new Error('tracker offline')) } });
    const described = reporter.describe({ error: new Error('x'), step: STEP, operation: OPERATION, tracker, scope: 'members', fallback });
    await new Promise(resolve => setTimeout(resolve, 0));
    process.off('unhandledRejection', onUnhandled);
    expect(described.error.requestId).toBe(ID);
    expect(unhandled).toEqual([]);
  });
});

test('a proxy property withdrawn after enumeration is reported as unavailable without reading the property', () => {
  const read = vi.fn(() => { throw new Error('property value must not be read'); });
  const target = { reason: 'withdrawn' };
  const error = new Proxy(target, {
    get: read,
    getOwnPropertyDescriptor(_target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (key === 'reason') Reflect.deleteProperty(target, key);
      return descriptor;
    },
  });
  expect(describeThrownValue({ value: error })).toBe('{ reason: undefined }');
  expect(read).not.toHaveBeenCalled();
});

test('sequence IDs throw a diagnostic at the exhausted position rather than reusing an ID', () => {
  const ids = createSequenceIds({ ids: ['first-id', 'second-id'] });
  expect([ids.newId(), ids.newId()]).toEqual(['first-id', 'second-id']);
  expect(() => ids.newId()).toThrow(new RangeError('createSequenceIds: the test asked for ID 3 but listed 2.'));
});

test('the recording tracker provides its trace and preserves the result and failure identity of work', async () => {
  const { observability, reports } = createRecordingObservability();
  const tracker = observability.trackOperation({ name: 'site.export' });
  const value = { output: 'complete' };
  const failure = new Error('write failed');
  expect(tracker.traceIds?.()).toEqual({ traceId: 'test-trace', spanId: 'test-span' });
  expect(await tracker.run(async () => value)).toBe(value);
  await expect(tracker.run(async () => { throw failure; })).rejects.toBe(failure);
  tracker.end({ outcome: 'failed', failed: true });
  expect(reports).toEqual([]);
});

test('describeThrownValue names an unavailable message when an Error has neither a stack nor a string message', () => {
  const error = new Error('placeholder');
  Object.defineProperty(error, 'stack', { value: undefined });
  Object.defineProperty(error, 'message', { value: 42 });
  expect(describeThrownValue({ value: error })).toBe('Error: [message unavailable]');
});

test('a throwing trace lookup leaves the incident and its tracker copy intact', () => {
  const built = build();
  const result = built.reporter.record({ error: new Error('export failed'), step: STEP, operation: OPERATION,
    tracker: { ...tracker, traceIds() { throw new Error('trace unavailable'); } } });
  expect(result.errorId).toBe(ID);
  expect(built.entries.map(entry => entry.level)).toEqual(['error']);
  expect(built.reports.map(report => report.context)).toEqual([
    { operation: OPERATION, level: 'error', incidentId: ID, label: 'Error' },
  ]);
});

test('distinct occurrences get distinct IDs for a cached error and a receipt survives wrapping', () => {
  const built = build();
  const error = new Error('cached failure');
  const input = { error, step: STEP, operation: OPERATION, tracker };
  const first = built.reporter.record(input, { occurrence: {} });
  const second = built.reporter.record(input, { occurrence: {} });
  const wrapped = built.reporter.describe({ ...input, error: new Error('wrapped', { cause: error }), scope: 'members', fallback },
    { receipt: second.receipt! });
  expect([first.errorId, second.errorId]).toEqual([ID, 'ERR-0000-0000-0000-0002']);
  expect(wrapped.error.requestId).toBe(second.errorId);
  expect(JSON.stringify(wrapped)).not.toContain('receipt');
  expect(built.reports.map(report => report.context.incidentId)).toEqual([first.errorId, second.errorId]);
});

describe('runTracedOperation', () => {
  function tracing() {
    const end = vi.fn();
    const run = vi.fn();
    let active = false;
    const operationTracker = {
      run: <T>(work: () => T): T => {
        run(work);
        active = true;
        try { return work(); } finally { active = false; }
      },
      end,
    };
    const trackOperation = vi.fn(() => operationTracker);
    return { observability: { trackOperation }, operationTracker, trackOperation, run, end, isActive: () => active };
  }

  test('runs work in its tracker and ends once on success', async () => {
    const { observability, operationTracker, trackOperation, run, end, isActive } = tracing();
    const value = { exported: true };
    const work = vi.fn(async () => {
      expect(isActive()).toBe(true);
      return value;
    });

    await expect(runTracedOperation({ observability, name: OPERATION, work })).resolves.toBe(value);
    expect(trackOperation).toHaveBeenCalledExactlyOnceWith({ name: OPERATION });
    expect(run).toHaveBeenCalledOnce();
    expect(work).toHaveBeenCalledExactlyOnceWith(operationTracker);
    expect(end).toHaveBeenCalledExactlyOnceWith({ outcome: 'completed', failed: false });
  });

  test('ends with the failure verdict and rethrows the original cause', async () => {
    const { observability, end } = tracing();
    const cause = new Error('work failed');
    const verdict = { outcome: 'refused', failed: false };
    const failed = vi.fn(() => verdict);

    await expect(runTracedOperation({ observability, name: OPERATION,
      work: async () => { throw cause; } }, { failed })).rejects.toBe(cause);
    expect(failed).toHaveBeenCalledExactlyOnceWith(cause);
    expect(end).toHaveBeenCalledExactlyOnceWith(verdict);
  });

  test('a throwing failure callback still ends the tracker and preserves the original cause', async () => {
    const { observability, end } = tracing();
    const cause = new Error('work failed');
    const failed = vi.fn(() => { throw new Error('verdict callback failed'); });

    await expect(runTracedOperation({ observability, name: OPERATION,
      work: async () => { throw cause; } }, { failed })).rejects.toBe(cause);
    expect(failed).toHaveBeenCalledExactlyOnceWith(cause);
    expect(end).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', failed: true });
  });
});

test('drops a short exact secret used as an attribute key before tracking the operation or reporting', async () => {
  const built = build({ redaction: { exactSecrets: ['ivy'] } });
  const trackOperation = vi.fn(() => tracker);
  await runOperation({ deps: { observability: { trackOperation }, reporter: built.reporter },
    operation: OPERATION, step: STEP, scope: 'members', fallback,
    attributes: { ivy: 'hidden', reed: 'hidden', 'tool.id': 'site.export' },
    work: async () => { throw new Error('export failed'); },
  }, { exactSecrets: ['reed'] });
  const safe = { 'tool.id': 'site.export' };
  expect(trackOperation.mock.calls).toEqual([[{ name: OPERATION, attributes: safe }]]);
  expect(built.entries[0]?.meta?.attributes).toEqual(safe);
  expect(built.reports[0]?.context.attributes).toEqual(safe);
});

test.each([false, Promise.resolve(false)] as const)('a live tracker decline warns once with the local incident ID', async result => {
  const { logger, entries } = createRecordingLogger();
  const reporter = createErrorReporter({ ids: createSequenceIds({ ids: [ID] }), clock: createFixedClock({ iso: NOW }),
    logger, catalog, versions: { app: 'test', jini: 'test' }, observability: { reportError: () => result } });
  reporter.record({ error: new Error('write failed'), step: STEP, operation: OPERATION });
  await Promise.resolve();
  expect(entries.map(entry => [entry.level, entry.meta?.errorId, entry.meta?.reason])).toEqual([
    ['error', ID, undefined], ['warn', ID, 'declined'],
  ]);
});

test.each([createNoopObservabilityPort({}), { reportError: () => undefined }])('disabled and accepting ports keep the single host record', observability => {
  const { logger, entries } = createRecordingLogger();
  const reporter = createErrorReporter({ ids: createSequenceIds({ ids: [ID] }), clock: createFixedClock({ iso: NOW }),
    logger, catalog, versions: { app: 'test', jini: 'test' }, observability });
  reporter.record({ error: new Error('write failed'), step: STEP, operation: OPERATION });
  expect(entries.map(entry => [entry.level, entry.meta?.errorId])).toEqual([['error', ID]]);
});

test('an incident being recorded is reused by a reentrant clock with no occurrence token', () => {
  const { logger, entries } = createRecordingLogger();
  const { observability, reports } = createRecordingObservability();
  const failed = { error: new Error('write failed'), operation: OPERATION, step: STEP };
  const nestedIds: string[] = [];
  let entered = false;
  const clock = { nowMs: (): number => {
    if (!entered) { entered = true; nestedIds.push(reporter.record(failed).errorId); }
    return Date.parse(NOW);
  } };
  const reporter = createErrorReporter({
    ids: createSequenceIds({ ids: [ID, 'ERR-0000-0000-0000-0002'] }), clock, logger, observability,
    catalog, versions: { app: 'test', jini: 'test' },
  });
  expect(reporter.record(failed).errorId).toBe(ID);
  expect(nestedIds).toEqual([ID]);
  expect(entries.map(entry => entry.meta?.errorId)).toEqual([ID]);
  expect(reports.map(report => report.context.incidentId)).toEqual([ID]);
});
