import { describe, expect, it, vi } from 'vitest';
import { createRunLifecycle } from '../run-lifecycle.js';
import { createInMemoryEventLog, type EventLog } from '../event-log.js';
import { splitAtPartialSecret } from '../run-exact-secrets.js';

const SECRET = 'made-up-exact-value';

async function failedRun(lifecycle: ReturnType<typeof createRunLifecycle>, chunks: readonly string[], between: () => void = () => {}) {
  const logged: unknown[] = [];
  const { run } = await lifecycle.start({ contextRef: 'ctx' }, { runId: 'run-1' });
  await lifecycle.stream({ runId: run.id, onEvent: (event) => logged.push(event.payload) });
  for (const chunk of chunks) {
    await lifecycle.emit({ runId: run.id, input: { event: 'stderr', data: { chunk } } });
    between();
  }
  const status = await lifecycle.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });
  return { status, log: JSON.stringify(logged) };
}

describe('exact secrets in failure text', () => {
  it('holds back only an end that could start a secret, and never splits a whole one', () => {
    expect(splitAtPartialSecret({ text: 'error: made-up', secrets: [SECRET] })).toEqual({ ready: 'error: ', held: 'made-up' });
    expect(splitAtPartialSecret({ text: `use ${SECRET}`, secrets: [SECRET] })).toEqual({ ready: `use ${SECRET}`, held: '' });
    expect(splitAtPartialSecret({ text: 'plain text', secrets: [SECRET] })).toEqual({ ready: 'plain text', held: '' });
    expect(splitAtPartialSecret({ text: 'xx abcabc', secrets: ['abcabd', 'bcab'] })).toEqual({ ready: 'xx a', held: 'bcabc' });
  });

  it('masks a secret split over two stderr chunks and logs the held end at finish', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { readExactSecrets: () => [SECRET] });
    const { status, log } = await failedRun(lifecycle, ['failed with made-up-exa', 'ct-value then made-up']);
    expect(log).not.toContain('ct-value');
    expect(status.failure?.stderrTail).toBe('failed with [REDACTED:exact_secret] then made-up');
    expect(log).toContain('made-up');
  });

  it('masks a held split value together with its replacement after rotation', async () => {
    let current = SECRET;
    const next = 'replacement-value';
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { readExactSecrets: () => [current] });
    const { status, log } = await failedRun(lifecycle, ['old made-up-exa', `ct-value new ${next}`], () => { current = next; });
    expect(log).not.toContain(SECRET);
    expect(log).not.toContain(next);
    expect(status.failure?.stderrTail).toBe('old [REDACTED:exact_secret] new [REDACTED:exact_secret]');
  });

  it.each(['finish', 'emit'] as const)('retains held stderr after a rejected %s append', async (operation) => {
    const inner = createInMemoryEventLog({});
    const down = new Error('append failed');
    let failNext = false;
    const eventLog: EventLog = { ...inner, append: async (input, options) => {
      if (failNext) {
        failNext = false;
        throw down;
      }
      return inner.append(input, options);
    } };
    const lifecycle = createRunLifecycle({ eventLog }, { readExactSecrets: () => [SECRET] });
    const { run } = await lifecycle.start({ contextRef: 'ctx' });
    const emit = (chunk: string) => lifecycle.emit({ runId: run.id, input: { event: 'stderr', data: { chunk } } });
    const finish = () => lifecycle.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });
    await emit('diagnostic made-up');
    failNext = true;
    if (operation === 'finish') {
      await expect(finish()).rejects.toBe(down);
    } else {
      await expect(emit('-exact-value')).rejects.toBe(down);
      await emit('-exact-value');
    }
    const status = await finish();
    expect(status.failure?.stderrTail).toBe(operation === 'finish' ? 'diagnostic made-up' : 'diagnostic [REDACTED:exact_secret]');
  });

  it('waits for a pending stderr append before checking the next chunk or finishing', async () => {
    const inner = createInMemoryEventLog({});
    let release!: () => void;
    let entered!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const appending = new Promise<void>(resolve => { entered = resolve; });
    const events: string[] = [];
    const eventLog: EventLog = { ...inner, append: async (input, options) => {
      events.push(input.event);
      if (events.length === 2) {
        entered();
        await pending;
      }
      return inner.append(input, options);
    } };
    const lifecycle = createRunLifecycle({ eventLog }, { readExactSecrets: () => [SECRET] });
    const { run } = await lifecycle.start({ contextRef: 'ctx' });
    const emit = (chunk: string) => lifecycle.emit({ runId: run.id, input: { event: 'stderr', data: { chunk } } });
    const first = emit('diagnostic made-up');
    await appending;
    const second = emit('-exact-value');
    const finished = lifecycle.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    const status = await finished;
    expect(status.failure?.stderrTail).toBe('diagnostic [REDACTED:exact_secret]');
    expect(events).toEqual(['start', 'stderr', 'stderr', 'end']);
  });

  it('keeps a value masked after the host rotates it', async () => {
    let current = SECRET;
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { readExactSecrets: () => [current] });
    const next = 'second-made-up-value';
    const { status, log } = await failedRun(lifecycle, [`old ${SECRET} `, `new ${next} `], () => { current = next; });
    expect(log).not.toContain(SECRET);
    expect(log).not.toContain(next);
    expect(status.failure?.stderrTail).not.toContain(SECRET);
    expect(status.failure?.stderrTail).not.toContain(next);
  });

  it('leaves the failure text out, and still finishes, when the read throws', async () => {
    const onInternalError = vi.fn();
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, {
      onInternalError, readExactSecrets: () => { throw new Error('store is down'); },
    });
    const { status, log } = await failedRun(lifecycle, ['some free text']);
    expect(status.state).toBe('failed');
    expect(status.failure?.stderrTail).toBeUndefined();
    expect(status.failure?.vendorMessage).toBeUndefined();
    expect(log).not.toContain('some free text');
    await lifecycle.get({ runId: 'run-1' });
    await lifecycle.get({ runId: 'run-1' });
    expect(onInternalError.mock.calls.map(([context]) => [context.source, context.runId])).toEqual([['exact-secrets', 'run-1']]);
  });

  it('does not restore unreadable stderr after the secret reader recovers', async () => {
    let readable = false;
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, {
      onInternalError: () => {},
      readExactSecrets: () => {
        if (!readable) throw new Error('store is down');
        return [];
      },
    });
    const { status, log } = await failedRun(lifecycle, ['unreadable text', 'later diagnostic'], () => { readable = true; });
    expect(log).not.toContain('unreadable text');
    expect(status.failure?.stderrTail).toBe('later diagnostic');
  });

  it('masks the reason given to finish, and leaves it out when the read throws', async () => {
    for (const [read, expected] of [
      [() => [SECRET], 'stopped: [REDACTED:exact_secret]'],
      [() => { throw new Error('store is down'); }, undefined],
    ] as const) {
      const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { readExactSecrets: read, onInternalError: () => {} });
      const { run } = await lifecycle.start({ contextRef: 'ctx' }, { runId: 'run-1' });
      const ends: unknown[] = [];
      await lifecycle.stream({ runId: run.id, onEvent: (event) => { if (event.kind === 'end') ends.push((event.payload as { reason?: string }).reason); } });
      await lifecycle.finish({ runId: run.id, status: 'cancelled', code: null, signal: null, resumable: false }, { reason: `stopped: ${SECRET}` });
      expect(ends).toEqual([expected]);
    }
  });

  it('puts nothing on the lifecycle object that returns a secret value', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { readExactSecrets: () => [SECRET] });
    const plain = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    expect(Object.keys(lifecycle)).toEqual(Object.keys(plain));
    await lifecycle.start({ contextRef: 'ctx' }, { runId: 'run-1' });
    const added = Object.getOwnPropertySymbols(lifecycle).map((key) => (lifecycle as unknown as Record<symbol, (required: unknown) => unknown>)[key]!);
    expect(added.map((mask) => mask({ runId: 'run-1', text: `use ${SECRET}` }))).toEqual(['use [REDACTED:exact_secret]']);
    expect(added.map((mask) => mask({ runId: 'run-1', text: '' }))).toEqual(['']);
  });
});
