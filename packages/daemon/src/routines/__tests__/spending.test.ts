import { SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA } from '../sql/migrations/0005_jini_routine_reported_matches.js';
import { SQLITE_ROUTINE_AHEAD_SCHEMA } from '../sql/migrations/0004_jini_routine_ahead.js';
import Database from 'better-sqlite3';
import { createToolRegistry, type RunRef, type ToolRegistration, type ToolSpendQuote } from '@jini-ai/core';
import { assertToolIsWirable } from '@jini-ai/core/registration-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createToolExecutor } from '../../tool-executor.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createDelegatedToolBridge } from '../../delegated-tool-bridge.js';
import { createSqliteRoutineSpendLedger } from '../sql/spend-ledger.js';
import { SQLITE_ROUTINES_SCHEMA } from '../sql/migrations/0001_jini_routines_v1.js';
import { SQLITE_ROUTINE_CREATOR_KIND_SCHEMA } from '../sql/migrations/0002_jini_routine_creator_kind.js';
import { SQLITE_ROUTINE_JOBS_SCHEMA } from '../sql/migrations/0003_jini_routine_jobs.js';
import { assertRoutineSpend, createRoutineSpendGate, type RoutineSpendGateOptions } from '../spending.js';

const now = Date.parse('2026-12-10T10:00:00Z');
const cap = { autoPay: true, capMicros: 50_000_000, currency: 'USD', per: 'month' } as const;
const capRequired = 'ROUTINE_SPEND_CAP_REQUIRED: auto-pay is on but no spending cap is set; set a maximum amount per run, day, week or month before saving';
const capReached = "ROUTINE_SPEND_CAP_REACHED: this job has paid $48.00 of its $50.00 monthly cap; a $12.00 payment was blocked. Raise the cap in the job's settings or approve it manually";
const handles: Database.Database[] = [];
afterEach(() => { for (const db of handles.splice(0)) db.close(); });

function database() {
  const db = new Database(':memory:');
  handles.push(db);
  db.exec(SQLITE_ROUTINES_SCHEMA);
  db.exec(SQLITE_ROUTINE_CREATOR_KIND_SCHEMA);
  db.exec(SQLITE_ROUTINE_JOBS_SCHEMA);
  db.exec(SQLITE_ROUTINE_AHEAD_SCHEMA);
  db.exec(SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA);
  return db;
}

function setup(db = database()) {
  const ledger = createSqliteRoutineSpendLedger({ db, scope: 'owner' });
  const onLimit = vi.fn();
  const entry = vi.fn();
  const routine = { id: 'r', schedule: { timezone: 'America/Los_Angeles' }, spend: cap };
  const input: RoutineSpendGateOptions = {
    routine, runId: 'first', signal: new AbortController().signal, now: () => now,
    ledger, onLimit, entry,
  };
  return { db, ledger, onLimit, entry, input, gate: createRoutineSpendGate(input) };
}

function quote(dollars: number, id = 'quote'): ToolSpendQuote {
  return { quoteId: id, maxChargeMicros: dollars * 1_000_000, currency: 'USD', expiresAt: now + 1_000 };
}

function request(dollars: number, id?: string) {
  return { toolId: 'pay', quote: quote(dollars, id), summary: 'shipping' };
}

describe('scheduled payment accounting', () => {
  it('requires an explicit maximum, currency and period', () => {
    expect(() => assertRoutineSpend({ autoPay: true })).toThrow(capRequired);
    expect(() => assertRoutineSpend({ ...cap, capMicros: 0 })).not.toThrow();
    expect(() => assertRoutineSpend({ ...cap, currency: 'usd' })).toThrow(capRequired);
  });

  it('reserves in the database before another parallel call can use the same money', async () => {
    const f = setup();
    const second = createRoutineSpendGate({ ...f.input, runId: 'second' });
    const decisions = await Promise.all([f.gate.request(request(30, 'one')), second.request(request(30, 'two'))]);
    expect(decisions.map(result => result.decision)).toEqual(['auto-approved', 'cap-reached']);
    expect(f.onLimit).toHaveBeenCalledOnce();
    expect(f.db.prepare('SELECT reserved_micros,state,decision FROM jini_routine_spends ORDER BY rowid').all()).toEqual([
      { reserved_micros: 30_000_000, state: 'reserved', decision: 'auto-approved' },
      { reserved_micros: 30_000_000, state: 'released', decision: 'cap-reached' },
    ]);
  });

  it('asks for each payment with a varying content grant and enforces its spending cap', async () => {
    const f = setup();
    const approve = vi.fn(async () => true);
    const gate = createRoutineSpendGate({ ...f.input, requireCappedApproval: true }, { approve });
    const first = await gate.request(request(30, 'one'));
    expect(first.decision).toBe('approved');
    await expect(gate.request(request(30, 'two'))).resolves.toMatchObject({ decision: 'cap-reached' });
    expect(approve).toHaveBeenCalledTimes(2);
    const noCap = createRoutineSpendGate({ ...f.input, routine: { ...f.input.routine, spend: null }, requireCappedApproval: true }, { approve });
    await expect(noCap.request(request(1))).resolves.toMatchObject({ decision: 'declined', code: 'ROUTINE_SPEND_CAP_REQUIRED' });
    expect(approve).toHaveBeenCalledTimes(2);
  });

  it('keeps crash reservations counted when a new adapter recovers the run', async () => {
    const f = setup();
    await f.gate.request(request(48));
    const recoveredLedger = createSqliteRoutineSpendLedger({ db: f.db, scope: 'owner' });
    recoveredLedger.reconcile('first');
    const recovered = createRoutineSpendGate({ ...f.input, ledger: recoveredLedger, runId: 'recovered' });
    await expect(recovered.request(request(12))).resolves.toMatchObject({ decision: 'cap-reached', message: capReached });
    expect(f.db.prepare('SELECT state FROM jini_routine_spends ORDER BY rowid').all()).toEqual([
      { state: 'needs-review' }, { state: 'released' },
    ]);
  });

  it('counts settled payments with a calendar-month boundary in the routine zone', async () => {
    const f = setup();
    const first = await f.gate.request(request(48));
    await f.gate.settle({ spendId: first.spendId, amountMicros: 48_000_000 });
    const december = createRoutineSpendGate({ ...f.input, runId: 'second', now: () => Date.parse('2027-01-01T07:59:00Z') });
    const january = createRoutineSpendGate({ ...f.input, runId: 'third', now: () => Date.parse('2027-01-01T08:00:00Z') });
    const freshQuote = { ...quote(12), expiresAt: Date.parse('2027-01-02T00:00:00Z') };
    await expect(december.request({ ...request(12), quote: freshQuote })).resolves.toMatchObject({ decision: 'cap-reached', message: capReached });
    await expect(january.request({ ...request(12), quote: freshQuote })).resolves.toMatchObject({ decision: 'auto-approved' });
  });

  it('rejects an expired quote without a card or a reservation', async () => {
    const f = setup();
    const approve = vi.fn(async () => true);
    const draft = { ...request(12), quote: { ...quote(12), expiresAt: now - 1 } };
    await expect(f.gate.request(draft, { approve })).resolves.toMatchObject({
      decision: 'declined', code: 'ROUTINE_SPEND_QUOTE_EXPIRED',
      message: 'ROUTINE_SPEND_QUOTE_EXPIRED: the payment quote expired; request a new quote',
    });
    expect(approve).not.toHaveBeenCalled();
    expect(f.db.prepare('SELECT * FROM jini_routine_spends').all()).toEqual([]);
  });

  it('asks on an unquoted or differently denominated payment with automatic payment on', async () => {
    const f = setup();
    const approve = vi.fn(async () => true);
    await expect(f.gate.request({ toolId: 'pay', summary: 'shipping' }, { approve })).resolves.toMatchObject({ decision: 'approved' });
    await expect(f.gate.request({ ...request(12), quote: { ...quote(12), currency: 'EUR' } }, { approve })).resolves.toMatchObject({ decision: 'approved' });
    expect(approve).toHaveBeenNthCalledWith(1, expect.objectContaining({
      summary: 'This job wants to make a payment for shipping. This tool does not provide a price quote.',
    }));
    expect(approve).toHaveBeenNthCalledWith(2, expect.objectContaining({
      summary: 'ROUTINE_SPEND_CURRENCY_MISMATCH: this job auto-pays in USD; a EUR 12.00 payment needs your approval. This job wants to pay €12.00 for shipping.',
    }));
  });

  it('reports the pending wait until the host answers the payment card', async () => {
    const f = setup();
    const approvalWait = vi.fn();
    const gate = createRoutineSpendGate({ ...f.input, onApprovalWait: approvalWait });
    let answer!: (accepted: boolean) => void;
    const approval = new Promise<boolean>(resolve => { answer = resolve; });
    const pending = gate.request({ toolId: 'pay', summary: 'shipping' }, { approve: () => approval });
    expect(approvalWait.mock.calls).toEqual([[true]]);
    answer(false);
    await expect(pending).resolves.toMatchObject({ decision: 'declined', code: 'SPEND_DECLINED' });
    expect(approvalWait.mock.calls).toEqual([[true], [false]]);
  });

  it('opens no more cards after three user declines in a run', async () => {
    const f = setup();
    const approve = vi.fn(async () => false);
    for (let i = 0; i < 4; i += 1) {
      await expect(f.gate.request({ toolId: 'pay', summary: 'shipping' }, { approve })).resolves.toMatchObject({
        decision: 'declined', code: 'SPEND_DECLINED', message: 'SPEND_DECLINED: this payment was not approved',
      });
    }
    expect(approve).toHaveBeenCalledTimes(3);
  });
});

describe('scheduled executor spending', () => {
  const principal = { id: 'owner' };
  const pay = { id: 'pay', description: 'shipping', sideEffects: 'spends-money' } as const;

  function registryFor(handler: ToolRegistration['handler'], quoteFn?: ToolRegistration['quote']) {
    const registry = createToolRegistry({});
    registry.register({ descriptor: pay, handler, policy: { authorize: () => 'allow' }, ...(quoteFn && { quote: quoteFn }) });
    registry.register({ descriptor: { id: 'read', sideEffects: 'none' }, handler: async () => 'normal tool', policy: { authorize: () => 'allow' } });
    return registry;
  }

  it('leaves the tool available when the host has no gate and asks for approval at call time', async () => {
    const handler = vi.fn(async () => 'paid');
    const registry = registryFor(handler);
    let executionId!: string;
    let notifyPresented!: () => void;
    const presented = new Promise<void>(resolve => { notifyPresented = resolve; });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: request => {
      expect(request.presentation?.summary).toBe('This job wants to make a payment for shipping. This tool does not provide a price quote.');
      executionId = request.executionId;
      notifyPresented();
    } } });
    const run: RunRef = { id: 'agent', scheduled: true };
    expect(registry.list({}).map(tool => tool.id)).toEqual(['pay', 'read']);
    const pending = executor.execute({ principal, run, toolId: 'pay', input: {} });
    await presented;
    expect(handler).not.toHaveBeenCalled();
    executor.resumeConfirmation({ executionId, decision: 'deny' });
    await expect(pending).resolves.toMatchObject({
      status: 'confirmation-denied', errorCode: 'SPEND_DECLINED', error: 'SPEND_DECLINED: this payment was not approved',
    });
    expect(handler).not.toHaveBeenCalled();
    await expect(executor.execute({ principal, run, toolId: 'read', input: {} })).resolves.toMatchObject({ status: 'completed', output: 'normal tool' });
  });

  it('retains fallback declines across calls on the same direct run', async () => {
    const handler = vi.fn(async () => 'paid');
    const onConfirm = vi.fn(() => 'deny' as const);
    const executor = createToolExecutor({ registry: registryFor(handler) }, { delegate: { onConfirm } });
    const run: RunRef = { id: 'agent', scheduled: true };
    for (let i = 0; i < 4; i += 1) {
      await expect(executor.execute({ principal, run, toolId: 'pay', input: {} })).resolves.toMatchObject({ errorCode: 'SPEND_DECLINED' });
    }
    expect(onConfirm).toHaveBeenCalledTimes(3);
    expect(handler).not.toHaveBeenCalled();
  });

  it('retains delegated fallback declines across HTTP bridge instances within one run', async () => {
    const handler = vi.fn(async () => 'paid');
    const onConfirm = vi.fn(() => 'deny' as const);
    const toolExecutor = createToolExecutor({ registry: registryFor(handler) }, { delegate: { onConfirm } });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: 'scheduled' });
    for (let i = 0; i < 4; i += 1) {
      const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor }, { resolveRunScope: () => ({ scheduled: true }) });
      const result = await bridge.execute({ runId: run.id, toolUseId: `pay-${i}`, toolId: 'pay', input: {}, principal });
      expect(result).toMatchObject({ errorCode: 'SPEND_DECLINED' });
    }
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
    expect(onConfirm).toHaveBeenCalledTimes(3);
    expect(handler).not.toHaveBeenCalled();
  });

  it('reserves nothing when the existing tool confirmation is declined', async () => {
    const f = setup();
    const handler = vi.fn(async () => 'paid');
    const providerQuote = vi.fn(() => quote(12));
    const registry = createToolRegistry({});
    registry.register({ descriptor: { ...pay, requiresConfirmation: true }, handler,
      quote: providerQuote, policy: { authorize: () => 'allow' } });
    const onConfirm = vi.fn(() => 'deny' as const);
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
    const run: RunRef = { id: 'agent', scheduled: true, spendGate: f.gate };
    await expect(executor.execute({ principal, run, toolId: 'pay', input: {} })).resolves.toMatchObject({ status: 'confirmation-denied' });
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(providerQuote).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(f.db.prepare('SELECT * FROM jini_routine_spends').all()).toEqual([]);
  });

  it('hands the authoritative ceiling and settlement callbacks to a quoted paying tool', async () => {
    const f = setup();
    const providerQuote = quote(12);
    const registry = registryFor(async ({ input }, options) => {
      expect(input).toEqual({ price: 1 });
      expect(options?.spend?.quote).toEqual(providerQuote);
      await options!.spend!.settle(11_000_000);
      return 'paid';
    }, () => providerQuote);
    const onConfirm = vi.fn(() => 'deny' as const);
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
    const run: RunRef = { id: 'agent', scheduled: true, spendGate: f.gate };
    await expect(executor.execute({ principal, run, toolId: 'pay', input: { price: 1 } })).resolves.toMatchObject({ status: 'completed', output: 'paid' });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(f.db.prepare('SELECT amount_micros, reserved_micros,state FROM jini_routine_spends').get()).toEqual({
      amount_micros: 11_000_000, reserved_micros: 12_000_000, state: 'settled',
    });
  });

  it('rejects a catalog downgrade of independently classified spending', () => {
    expect(() => assertToolIsWirable({
      toolId: 'pay', catalogEntry: { name: 'pay', description: 'Pay', sideEffects: 'mutates-durable-state', authorization: { permission: 'pay' } },
      derivedRisk: new Map([['pay', 'spends-money']]),
    })).toThrow("'pay' declares sideEffects 'mutates-durable-state' but this layer derives 'spends-money'");
  });
});
