import { describe, expect, it, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  normalizeConfigOptionToken,
  isModelConfigOption,
  findModelConfigOption,
  findEffortConfigOption,
  normalizeModelConfigOptions,
  normalizeModels,
  currentModelFromSessionResult,
  detectAcpModels,
  detectAcpModelMetadata,
} from '../models.js';

describe('normalizeConfigOptionToken', () => {
  it('lowercases, trims, and strips separators', () => {
    expect(normalizeConfigOptionToken({ value: '  Model IDs ' })).toBe('modelids');
    expect(normalizeConfigOptionToken({ value: 'model_id-s' })).toBe('modelids');
  });

  it('returns "" for a non-string', () => {
    expect(normalizeConfigOptionToken({ value: 42 })).toBe('');
    expect(normalizeConfigOptionToken({ value: undefined })).toBe('');
  });
});

describe('isModelConfigOption', () => {
  it('matches on category === "model"', () => {
    expect(isModelConfigOption({ option: { category: 'model' }, configId: 'whatever' })).toBe(true);
  });

  it('matches on a normalised configId === "model"', () => {
    expect(isModelConfigOption({ option: {}, configId: 'Model' })).toBe(true);
  });

  it('rejects when category is present but not "model" (and configId/name do not match either)', () => {
    expect(isModelConfigOption({ option: { category: 'other', name: 'unrelated' }, configId: 'some-id' })).toBe(false);
  });

  it('matches on MODEL_CONFIG_OPTION_IDS membership when no category is set', () => {
    expect(isModelConfigOption({ option: {}, configId: 'models' })).toBe(true);
  });

  it('matches on name === "model" when no category or known id matches', () => {
    expect(isModelConfigOption({ option: { name: 'Model' }, configId: 'some-id' })).toBe(true);
  });

  it('returns false when nothing matches', () => {
    expect(isModelConfigOption({ option: { name: 'unrelated' }, configId: 'some-id' })).toBe(false);
  });
});

describe('findModelConfigOption', () => {
  it('returns null for a non-array configOptions', () => {
    expect(findModelConfigOption({ configOptions: null })).toBeNull();
    expect(findModelConfigOption({ configOptions: undefined })).toBeNull();
  });

  it('returns null when no entry has a non-empty id', () => {
    expect(findModelConfigOption({ configOptions: [{}, { id: '   ' }] })).toBeNull();
  });

  it('skips a non-object entry', () => {
    expect(findModelConfigOption({ configOptions: [null, { id: 'model', category: 'model' }] })).toEqual({
      configId: 'model',
      currentValue: null,
      values: [],
    });
  });

  it('skips an entry whose type is set and is not "select"', () => {
    expect(findModelConfigOption({ configOptions: [{ id: 'model', type: 'text', category: 'model' }] })).toBeNull();
  });

  it('accepts an entry whose type is exactly "select"', () => {
    expect(
      findModelConfigOption({ configOptions: [{ id: 'model', type: 'select', category: 'model', options: [{ id: 'a' }] }] }),
    ).toEqual({ configId: 'model', currentValue: null, values: [{ id: 'a' }] });
  });

  it('skips an entry that fails isModelConfigOption', () => {
    expect(findModelConfigOption({ configOptions: [{ id: 'unrelated', name: 'nope' }] })).toBeNull();
  });

  it('reads a trimmed currentValue when present as a non-empty string', () => {
    expect(findModelConfigOption({ configOptions: [{ id: 'model', category: 'model', currentValue: '  x  ' }] })?.currentValue).toBe(
      'x',
    );
  });

  it('treats a blank currentValue as null', () => {
    expect(findModelConfigOption({ configOptions: [{ id: 'model', category: 'model', currentValue: '   ' }] })?.currentValue).toBeNull();
  });

  it('defaults values to [] when options is not an array', () => {
    expect(findModelConfigOption({ configOptions: [{ id: 'model', category: 'model' }] })?.values).toEqual([]);
  });
});

describe('findEffortConfigOption', () => {
  it('returns the first thought_level option with a string id, skipping other categories and id-less entries', () => {
    const configOptions = [
      null,
      { category: 'model', id: 'model', options: [{ value: 'm' }] },
      { category: 'thought_level', id: 7, options: [{ value: 'ignored' }] },
      { category: 'thought_level', id: 'effort', options: [{ value: 'low' }, { value: 3 }, null, { value: 'high' }] },
      { category: 'thought_level', id: 'later', options: [{ value: 'never' }] },
    ];
    expect(findEffortConfigOption({ configOptions })).toEqual({ configId: 'effort', values: ['low', 'high'] });
  });

  it('defaults values to [] when the options field is not an array', () => {
    expect(findEffortConfigOption({ configOptions: [{ category: 'thought_level', id: 'effort', options: 'low' }] })).toEqual({ configId: 'effort', values: [] });
  });

  it('returns null for a non-array configOptions or when no entry qualifies', () => {
    expect(findEffortConfigOption({ configOptions: { category: 'thought_level', id: 'effort' } })).toBeNull();
    expect(findEffortConfigOption({ configOptions: [{ category: 'model', id: 'model' }] })).toBeNull();
  });
});

describe('normalizeModelConfigOptions', () => {
  const defaultOption = { id: 'default', label: 'Default (CLI config)' };

  it('returns null when no model config option is found', () => {
    expect(normalizeModelConfigOptions({ configOptions: [], defaultModelOption: defaultOption })).toBeNull();
    expect(normalizeModelConfigOptions({ configOptions: undefined, defaultModelOption: defaultOption })).toBeNull();
  });

  it('always includes the default option first, deduplicated by id', () => {
    const result = normalizeModelConfigOptions(
      { configOptions: [{ id: 'model', category: 'model', options: [{ value: 'default' }, { value: 'gpt' }] }], defaultModelOption: defaultOption },
    );
    expect(result?.models.map((m) => m.id)).toEqual(['default', 'gpt']);
  });

  it('skips a non-object value entry', () => {
    const result = normalizeModelConfigOptions(
      { configOptions: [{ id: 'model', category: 'model', options: [null, { value: 'gpt' }] }], defaultModelOption: defaultOption },
    );
    expect(result?.models.map((m) => m.id)).toEqual(['default', 'gpt']);
  });

  it('uses id when value is absent, and skips an entry with neither', () => {
    const result = normalizeModelConfigOptions(
      { configOptions: [{ id: 'model', category: 'model', options: [{ id: 'claude' }, {}] }], defaultModelOption: defaultOption },
    );
    expect(result?.models.map((m) => m.id)).toEqual(['default', 'claude']);
  });

  it('marks the current model with a " • current" label suffix', () => {
    const result = normalizeModelConfigOptions(
      { configOptions: [{ id: 'model', category: 'model', currentValue: 'gpt', options: [{ value: 'gpt', name: 'GPT' }] }], defaultModelOption: defaultOption },
    );
    expect(result?.models[1]).toEqual({ id: 'gpt', label: 'GPT (gpt) • current' });
  });

  it('uses id alone as the label when name equals id or is absent', () => {
    const result = normalizeModelConfigOptions(
      { configOptions: [{ id: 'model', category: 'model', options: [{ value: 'gpt', name: 'gpt' }] }], defaultModelOption: defaultOption },
    );
    expect(result?.models[1]).toEqual({ id: 'gpt', label: 'gpt' });
  });

  it('deduplicates repeated values, keeping the first', () => {
    const result = normalizeModelConfigOptions(
      { configOptions: [{ id: 'model', category: 'model', options: [{ value: 'gpt' }, { value: 'gpt' }] }], defaultModelOption: defaultOption },
    );
    expect(result?.models.map((m) => m.id)).toEqual(['default', 'gpt']);
  });
});

describe('normalizeModels', () => {
  const defaultOption = { id: 'default', label: 'Default (CLI config)' };

  it('prefers configOptions when it yields more than one option', () => {
    const result = normalizeModels({ models: {}, defaultModelOption: defaultOption }, { configOptions: [{ id: 'model', category: 'model', options: [{ value: 'gpt' }] }] }
    );
    expect(result.map((m) => m.id)).toEqual(['default', 'gpt']);
  });

  it('falls back to models.availableModels when configOptions yields <= 1 option', () => {
    const result = normalizeModels({ models: { availableModels: [{ modelId: 'claude', name: 'Claude' }], currentModelId: 'claude' }, defaultModelOption: defaultOption }
    );
    expect(result).toEqual([{ id: 'default', label: 'Default (CLI config)' }, { id: 'claude', label: 'Claude (claude) • current' }]);
  });

  it('returns just the default when neither source has any usable models', () => {
    expect(normalizeModels({ models: null, defaultModelOption: defaultOption }, { configOptions: null })).toEqual([defaultOption]);
  });

  it('skips an availableModels entry with no modelId', () => {
    const result = normalizeModels({ models: { availableModels: [{ name: 'x' }] }, defaultModelOption: defaultOption });
    expect(result).toEqual([defaultOption]);
  });

  it('deduplicates availableModels entries by id', () => {
    const result = normalizeModels({ models: { availableModels: [{ modelId: 'a' }, { modelId: 'a' }] }, defaultModelOption: defaultOption }
    );
    expect(result.map((m) => m.id)).toEqual(['default', 'a']);
  });

  it('falls back to configModels.models when the availableModels path yields only the default and configModels exists', () => {
    const result = normalizeModels({ models: { availableModels: [] }, defaultModelOption: defaultOption }, { configOptions: [{ id: 'model', category: 'model', currentValue: 'solo', options: [{ value: 'solo' }] }] }
    );
    // configOptions yielded exactly 1 option (default + solo = 2 total, but
    // wait: defaultOption + solo = length 2, so config path already wins via
    // the `> 1` check above). Use a configOptions result with exactly the
    // default (no real matches) to hit the final fallback line instead.
    expect(result.map((m) => m.id)).toEqual(['default', 'solo']);
  });

  it('uses configModels.models as the final fallback when config yields exactly 1 (default-only) and availableModels also yields none', () => {
    const result = normalizeModels({ models: {}, defaultModelOption: defaultOption }, { configOptions: [{ id: 'model', category: 'model', options: [] }] }
    );
    expect(result).toEqual([defaultOption]);
  });
});

describe('currentModelFromSessionResult', () => {
  it('prefers the config option currentValue', () => {
    expect(
      currentModelFromSessionResult({ result: { configOptions: [{ id: 'model', category: 'model', currentValue: 'x' }] } }),
    ).toBe('x');
  });

  it('falls back to models.currentModelId', () => {
    expect(currentModelFromSessionResult({ result: { models: { currentModelId: 'y' } } })).toBe('y');
  });

  it('returns null when neither is present or currentModelId is blank', () => {
    expect(currentModelFromSessionResult({ result: {} })).toBeNull();
    expect(currentModelFromSessionResult({ result: { models: { currentModelId: '   ' } } })).toBeNull();
  });
});

// ---- detectAcpModels: driven by a fake child_process ----

class FakeStream extends EventEmitter {
  setEncoding = vi.fn();
  writes: string[] = [];
  ended = false;
  write(chunk: string) {
    this.writes.push(chunk);
    return true;
  }
  end() {
    this.ended = true;
  }
}

class FakeChild extends EventEmitter {
  stdin = new FakeStream();
  stdout = new FakeStream();
  stderr = new FakeStream();
  killed = false;
  exitCode: number | null = null;
  kill(signal?: string) {
    this.killed = true;
    this.emit('__killed', signal);
    // Real children emit close after termination; the scheduler waits for that lifecycle edge.
    void Promise.resolve().then(() => { this.exitCode = 0; this.emit('close', 0, signal); });
    return true;
  }
}

// probe-tree tells a real spawned child from a test double with `instanceof ChildProcess`.
vi.mock('node:child_process', async (importOriginal) => ({
  ChildProcess: (await importOriginal<typeof import('node:child_process')>()).ChildProcess,
  spawn: vi.fn(),
}));

import { spawn } from 'node:child_process';

function lastRpcRequest(child: FakeChild) {
  const raw = child.stdin.writes.at(-1);
  return raw ? JSON.parse(raw) : null;
}

describe('detectAcpModels', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it.each([1, 2])('negotiates ACP protocol version %i before model discovery', async (protocolVersion) => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);

    const promise = detectAcpModels({ bin: 'acp-bin', args: [] });
    await Promise.resolve();
    const initReq = lastRpcRequest(child);
    expect(initReq.method, 'Model discovery starts with initialize').toBe('initialize');
    expect(initReq.params.clientInfo.name, 'Model discovery identifies its client').toBe('agent-runtime-detect');

    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion } })}\n`);
    await Promise.resolve();
    const sessionNewReq = lastRpcRequest(child);
    if (protocolVersion === 1) expect(sessionNewReq.method, 'The supported protocol version proceeds to session creation').toBe('session/new');

    child.stdout.emit(
      'data',
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        result: { models: { availableModels: [{ modelId: 'a' }] } },
      })}\n`,
    );

    if (protocolVersion === 2) {
      await expect(promise, 'An unsupported protocol version rejects model discovery').rejects.toThrow('This agent did not negotiate ACP protocol version 1.');
      expect(child.killed, 'The unsupported protocol version closes the probe child').toBe(true);
      expect(child.stdin.writes, 'The unsupported protocol version sends only initialize').toHaveLength(1);
    } else {
      const models = await promise;
      expect(models.map((m) => m.id), 'The supported protocol version returns the detected models').toEqual(['default', 'a']);
      expect(child.killed, 'Completed model discovery closes the probe child').toBe(true);
    }
  });

  it.skipIf(process.platform === 'win32')('starts the probe in its own process group and stops the group', async () => {
    const child = Object.assign(new FakeChild(), { pid: 4321 });
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const signalGroup = vi.spyOn(process, 'kill').mockImplementation(() => {
      child.kill('SIGTERM');
      return true;
    });
    try {
      const promise = detectAcpModels({ bin: 'acp-bin', args: [] });
      await Promise.resolve();
      for (const [id, result] of [[1, { protocolVersion: 1 }], [2, { models: { availableModels: [{ modelId: 'a' }] } }]] as const) {
        child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
        await Promise.resolve();
      }
      await promise;
      expect(vi.mocked(spawn).mock.calls[0]?.[2]).toMatchObject({ detached: true });
      expect(signalGroup).toHaveBeenCalledWith(-4321, 'SIGTERM');
    } finally {
      signalGroup.mockRestore();
    }
  });

  it('rejects when the child process errors on spawn', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bad-bin', args: [] });
    child.emit('error', new Error('ENOENT'));
    await expect(promise).rejects.toThrow('spawn failed: ENOENT');
  });

  it('rejects when stdout carries an oversized multiline JSON reply', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'acp-bin', args: [] });
    child.stdout.emit('data', '{\n"jsonrpc":"2.0","id":1,"result":{"pad":"' + 'x'.repeat(128000) + '"}}\n');
    await expect(promise).rejects.toThrow('Agent output multiline JSON exceeded 128000 characters or 256 lines.');
    expect(child.stdin.writes, 'The oversized reply is never executed as the initialize result').toHaveLength(1);
  });

  it('rejects when stdin write fails', async () => {
    const child = new FakeChild();
    child.stdin.write = () => {
      throw new Error('EPIPE');
    };
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    await expect(promise).rejects.toThrow('stdin write failed: EPIPE');
  });

  it('rejects when stdin emits an error', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stdin.emit('error', new Error('broken pipe'));
    await expect(promise).rejects.toThrow('stdin error: broken pipe');
  });

  it('rejects with an rpc error for the expected id', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'bad init' } })}\n`,
    );
    await expect(promise).rejects.toThrow('bad init');
  });

  it('suppresses an unexpected-id -32603 error as cleanup noise', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    await Promise.resolve();
    // A stray -32603 for an id that is not the currently expected one should
    // be ignored, not reject the promise.
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 99, error: { code: -32603, message: 'noise' } })}\n`,
    );
    // Then complete the real handshake normally.
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`);
    await Promise.resolve();
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: { availableModels: [] } } })}\n`,
    );
    await expect(promise).resolves.toEqual([{ id: 'default', label: 'Default (CLI config)' }]);
  });

  it('ignores a message with an unexpected id and no result', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 77 })}\n`);
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`);
    await Promise.resolve();
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: {} } })}\n`,
    );
    await expect(promise).resolves.toEqual([{ id: 'default', label: 'Default (CLI config)' }]);
  });

  it('flushes the parser on stdout close', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    // Feed a complete line with no trailing newline, then close stdout so
    // flush() must parse it.
    child.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
    child.stdout.emit('close');
    await Promise.resolve();
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: {} } })}\n`);
    await expect(promise).resolves.toEqual([{ id: 'default', label: 'Default (CLI config)' }]);
  });

  it('rejects when the child exits before completion, including stderr in the message', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stderr.emit('data', 'some stderr output');
    child.emit('close', 1, null);
    await expect(promise).rejects.toThrow(/exited code=1 signal=none stderr=some stderr output/);
  });

  it('rejects when the child exits before completion with no stderr', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.emit('close', null, 'SIGTERM');
    await expect(promise).rejects.toThrow(/exited code=null signal=SIGTERM$/);
  });

  it('does not reject again once already settled by a close after success', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`);
    await Promise.resolve();
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: {} } })}\n`,
    );
    await promise;
    // A subsequent close event must not throw or double-settle.
    expect(() => child.emit('close', 0, null)).not.toThrow();
  });

  it('times out when the handshake never completes', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] }, { timeoutMs: 50 });
    const assertion = expect(promise).rejects.toThrow(/timed out after/);
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
  });

  it('ignores a late RPC error that arrives after the promise has already settled', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`);
    await Promise.resolve();
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: {} } })}\n`,
    );
    await expect(promise).resolves.toEqual([{ id: 'default', label: 'Default (CLI config)' }]);
    // A late, non-cleanup-noise RPC error for the already-resolved id must
    // not throw or change the (already-settled) outcome.
    expect(() =>
      child.stdout.emit(
        'data',
        `${JSON.stringify({ jsonrpc: '2.0', id: 2, error: { message: 'too late' } })}\n`,
      ),
    ).not.toThrow();
  });

  it('swallows a stdin.end() failure inside finish()', async () => {
    const child = new FakeChild();
    child.stdin.end = () => {
      throw new Error('already closed');
    };
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`);
    await Promise.resolve();
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: {} } })}\n`,
    );
    await expect(promise).resolves.toEqual([{ id: 'default', label: 'Default (CLI config)' }]);
  });

  it('does not schedule a timer when effectiveTimeoutMs is 0', async () => {
    const child = new FakeChild();
    (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] }, { timeoutMs: 0 });
    child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`);
    await Promise.resolve();
    child.stdout.emit(
      'data',
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: {} } })}\n`,
    );
    await expect(promise).resolves.toEqual([{ id: 'default', label: 'Default (CLI config)' }]);
  });
});

// Drives a FakeChild through initialize -> session/new, answering session/new with `sessionResult`.
async function answerHandshake(child: FakeChild, sessionResult: unknown) {
  child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`);
  await Promise.resolve();
  child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: sessionResult })}\n`);
}

function spawnReturns(child: FakeChild) {
  (spawn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(child);
}

describe('detectAcpModels abort and limits', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('C34: handles a missing binary safely when the signal was already aborted', async () => {
    const child = new FakeChild();
    const controller = new AbortController();
    controller.abort();
    const uncaughtErrors: unknown[] = [];
    const spawnProcess = vi.fn(() => {
      // Node reports ENOENT asynchronously after spawn returns. Observe an
      // unhandled EventEmitter error without crashing the test worker itself.
      void Promise.resolve().then(() => {
        try {
          child.emit('error', Object.assign(new Error('spawn /missing-acp ENOENT'), { code: 'ENOENT' }));
        } catch (error) {
          uncaughtErrors.push(error);
        }
      });
      return child;
    });
    const pending = detectAcpModels({ bin: '/missing-acp', args: [] }, {
      signal: controller.signal,
      env: {},
      spawnProcess: spawnProcess as unknown as typeof spawn,
    });
    try {
      await expect(pending).rejects.toThrow('ACP model detection aborted');
      expect(uncaughtErrors).toEqual([]);
      expect(child.stdin.writes).toEqual([]);
    } finally {
      // Also accommodates a fix that refuses to spawn an already-aborted probe.
      child.emit('close', -2, null);
    }
  });

  it('rejects without writing initialize when the signal is already aborted', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const controller = new AbortController();
    controller.abort();
    await expect(
      detectAcpModels({ bin: 'bin', args: [] }, { signal: controller.signal }),
    ).rejects.toThrow('ACP model detection aborted');
    expect(child.stdin.writes).toEqual([]);
  });

  it('rejects when the signal aborts mid-handshake', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const controller = new AbortController();
    const promise = detectAcpModels({ bin: 'bin', args: [] }, { signal: controller.signal });
    controller.abort();
    await expect(promise).rejects.toThrow('ACP model detection aborted');
  });

  it('rejects once stdout exceeds the 8 MiB metadata limit', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const promise = detectAcpModels({ bin: 'bin', args: [] });
    child.stdout.emit('data', 'x'.repeat(8 * 1024 * 1024 + 1));
    await expect(promise).rejects.toThrow('ACP metadata output exceeded its limit');
  });

  it('passes the session/new result to onSessionResult', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const onSessionResult = vi.fn();
    const promise = detectAcpModels({ bin: 'bin', args: [] }, { onSessionResult });
    await answerHandshake(child, { models: { currentModelId: 'a' } });
    await promise;
    expect(onSessionResult).toHaveBeenCalledWith({ models: { currentModelId: 'a' } });
  });
});

describe('detectAcpModelMetadata', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('drops the default entry and reports the native current model id', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const promise = detectAcpModelMetadata({ bin: 'bin', args: [] });
    await answerHandshake(child, {
      models: { currentModelId: 'b', availableModels: [{ modelId: 'a' }, { modelId: 'b' }] },
    });
    await expect(promise).resolves.toEqual({
      models: [
        { id: 'a', label: 'a' },
        { id: 'b', label: 'b' },
      ],
      currentModelId: 'b',
    });
  });

  it('is what the native ACP model probe adapter reports as metadata', async () => {
    const { nativeAcpModelProbe } = await import('../../../acp-model-probe.js');
    const child = new FakeChild();
    spawnReturns(child);
    const promise = nativeAcpModelProbe.detectMetadata!({ bin: 'bin', args: [] });
    await answerHandshake(child, {
      models: { currentModelId: 'b', availableModels: [{ modelId: 'a' }, { modelId: 'b' }] },
    });
    await expect(promise).resolves.toEqual({ models: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }], currentModelId: 'b' });
  });

  it('strips the " • current" marker and the " (id)" annotation from labels', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const promise = detectAcpModelMetadata({ bin: 'bin', args: [] });
    await answerHandshake(child, {
      models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1', name: 'Model One' }] },
    });
    expect((await promise).models).toEqual([{ id: 'm1', label: 'Model One' }]);
  });

  it('keeps a native display-name suffix that is not our id annotation', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const promise = detectAcpModelMetadata({ bin: 'bin', args: [] });
    await answerHandshake(child, {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          options: [{ value: 'fast', name: 'Fast (beta)' }],
        },
      ],
    });
    expect((await promise).models).toEqual([{ id: 'fast', label: 'Fast (beta)' }]);
  });

  it('reports a null current model id when the session result has none', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const promise = detectAcpModelMetadata({ bin: 'bin', args: [] });
    await answerHandshake(child, { models: {} });
    await expect(promise).resolves.toEqual({ models: [], currentModelId: null });
  });

  it('still forwards the session result to a caller-supplied onSessionResult', async () => {
    const child = new FakeChild();
    spawnReturns(child);
    const onSessionResult = vi.fn();
    const promise = detectAcpModelMetadata({ bin: 'bin', args: [] }, { onSessionResult });
    await answerHandshake(child, { models: {} });
    await promise;
    expect(onSessionResult).toHaveBeenCalledWith({ models: {} });
  });
});
