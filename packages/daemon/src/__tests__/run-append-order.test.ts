import { expect, it } from 'vitest';
import { createInMemoryEventLog, type EventLog } from '../event-log.js';
import { createRunLifecycle } from '../run-lifecycle.js';

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

async function delayedWrite(committed: boolean) {
  const log = createInMemoryEventLog({});
  const entered = gate();
  const resume = gate();
  const eventLog: EventLog = {
    ...log,
    async append(input) {
      if (input.event !== 'agent') return log.append(input);
      const entry = committed ? await log.append(input) : undefined;
      entered.release();
      await resume.ready;
      return entry ?? log.append(input);
    },
  };
  const lifecycle = createRunLifecycle({ eventLog });
  const { run: { id: runId } } = await lifecycle.start({ contextRef: 'stream' });
  const writing = lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'a' } } });
  await entered.ready;
  return { lifecycle, runId, writing, release: resume.release, log, eventLog };
}

it('commits an accepted event before end even without media preparation', async () => {
  const { lifecycle, runId, writing, release, log } = await delayedWrite(false);
  const finishing = lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: false });
  await new Promise<void>(resolve => setImmediate(resolve));
  release();
  await Promise.all([writing, finishing]);
  const replay = await log.replay({ runId, afterCursor: null });
  expect(replay.kind === 'ok' && replay.entries.map(entry => entry.event)).toEqual(['start', 'agent', 'end']);
});

it('delivers a replayed write only once when its acknowledgement arrives after subscription', async () => {
  const { lifecycle, runId, writing, release } = await delayedWrite(true);
  const events: string[] = [];
  await lifecycle.stream({ runId, onEvent: event => events.push(event.kind) });
  expect(events).toEqual(['start', 'agent']);
  release();
  await writing;
  await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'b' } } });
  await lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: false });
  expect(events).toEqual(['start', 'agent', 'agent', 'end']);
});

it('honors a reconnect cursor while its notification is buffered during replay', async () => {
  const { lifecycle, runId, writing, release, log, eventLog } = await delayedWrite(true);
  const snapshot = await log.replay({ runId, afterCursor: null });
  if (snapshot.kind !== 'ok') throw new Error('Missing replay');
  const afterCursor = snapshot.entries.at(-1)!.id;
  const events: string[] = [];
  eventLog.replay = async input => {
    const replay = await log.replay(input);
    release();
    await writing;
    return replay;
  };
  const subscription = lifecycle.stream({ runId, onEvent: event => events.push(event.kind) }, { afterCursor });
  await Promise.all([subscription, writing]);
  expect(events).toEqual([]);
});

it('keeps the completed outcome for waiters when an end subscriber immediately resumes', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run: { id: runId } } = await lifecycle.start({ contextRef: 'retry' });
  const waiting = lifecycle.waitForTerminal({ runId });
  let retry: ReturnType<typeof lifecycle.resume> | undefined;
  await lifecycle.stream({ runId, onEvent: event => {
    if (event.kind === 'end' && !retry) retry = lifecycle.resume({ runId });
  } });
  const finished = await lifecycle.finish({ runId, status: 'failed', code: 1, signal: null, resumable: true });
  expect.soft(finished).toMatchObject({ state: 'failed', endedAt: expect.any(Number) });
  expect.soft(await waiting).toMatchObject({ state: 'failed', endedAt: expect.any(Number) });
  expect(await retry).toMatchObject({ resumed: true, run: { state: 'running' } });
  expect(await lifecycle.get({ runId })).toMatchObject({ state: 'running' });
  await lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: false });
});

it('drains an append that requests completion of its own run without waiting on itself', async () => {
  const log = createInMemoryEventLog({});
  const eventLog: EventLog = {
    ...log,
    async append(input) {
      if (input.event === 'agent') {
        await Promise.resolve();
        await lifecycle.finish({ runId: input.runId, status: 'succeeded', code: 0, signal: null, resumable: false });
      }
      return log.append(input);
    },
  };
  const lifecycle = createRunLifecycle({ eventLog });
  const { run: { id: runId } } = await lifecycle.start({ contextRef: 'nested' });
  const writing = lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'last' } } });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(await lifecycle.get({ runId })).toMatchObject({ state: 'succeeded' });
  await writing;
  const replay = await log.replay({ runId, afterCursor: null });
  expect(replay.kind === 'ok' && replay.entries.map(entry => entry.event)).toEqual(['start', 'agent', 'end']);
});
