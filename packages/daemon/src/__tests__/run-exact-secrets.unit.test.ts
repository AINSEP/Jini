import { describe, expect, it, vi } from 'vitest';
import { createRunLifecycle } from '../run-lifecycle.js';
import { createInMemoryEventLog } from '../event-log.js';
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
    expect(onInternalError).toHaveBeenCalledWith(expect.objectContaining({ source: 'exact-secrets', runId: 'run-1' }));
  });
});
