/** Characterizes the retained host policy while public storage arguments become objects. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { closeHttpServer, installGracefulShutdown, normalizeDaemonBindHost } from '../host-bootstrap.js';
import { CORE_CAPABILITIES, JINI_PROFILES, isCapabilityId } from '../feature.js';
afterEach(() => { vi.useRealTimers(); });

describe('retained host and capability policy', () => {
  it('stringifies nonstring bind hosts and falls back only for nullish or blank input', () => {
    expect(normalizeDaemonBindHost({ input: 127 })).toBe('127');
    expect(normalizeDaemonBindHost({ input: false })).toBe('false');
    expect(normalizeDaemonBindHost({ input: null })).toBe('127.0.0.1');
    expect(normalizeDaemonBindHost({ input: '   ' })).toBe('127.0.0.1');
  });

  it('resolves at the hard deadline even before the close callback, and ignores its late error', async () => {
    vi.useFakeTimers();
    let callback!: (error?: Error) => void;
    const server = {
      listening: true, close: (cb: typeof callback) => { callback = cb; },
      closeIdleConnections: vi.fn(), closeAllConnections: vi.fn(),
    } as unknown as Server;
    const closed = closeHttpServer(server, { closeTimeoutMs: 50, idleCloseMs: 10 });
    await vi.advanceTimersByTimeAsync(50);
    await expect(closed).resolves.toBeUndefined();
    expect(server.closeAllConnections).toHaveBeenCalledTimes(1);
    callback(new Error('late close failure'));
    await expect(closed).resolves.toBeUndefined();
  });

  it('keeps the frozen three-part embedding grant and rejects unknown capabilities', () => {
    expect(CORE_CAPABILITIES).toEqual(['run:transport', 'agent:discovery', 'tool:delegated']);
    expect(JINI_PROFILES['agent-core-v1'].grants).toEqual(CORE_CAPABILITIES);
    expect(isCapabilityId({ value: 'run:transport' })).toBe(true);
    expect(isCapabilityId({ value: 'host:exce' })).toBe(false);
    expect(isCapabilityId({ value: '__proto__' })).toBe(false);
  });

  it('installs and removes signal listeners through the supplied process port', async () => {
    const listeners = new Map<string, (signal: NodeJS.Signals) => void>();
    const onExit = vi.fn();
    const stop = vi.fn().mockResolvedValue(undefined);
    const signalProcess = {
      on: vi.fn((signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void) => { listeners.set(signal, listener); }),
      off: vi.fn((signal: NodeJS.Signals) => { listeners.delete(signal); }),
      exit: onExit,
    };
    const handle = installGracefulShutdown({ stop }, { process: signalProcess });
    listeners.get('SIGTERM')!('SIGTERM');
    listeners.get('SIGINT')!('SIGINT');
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledWith(0));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledTimes(1);
    handle.uninstall();
    expect([...listeners.keys()]).toEqual([]);
  });

  it('a stop() that fails after the forced exit neither exits again nor clears the spent timer', async () => {
    vi.useFakeTimers();
    let listener!: (signal: NodeJS.Signals) => void;
    let rejectStop!: (error: Error) => void;
    const logger = { error: vi.fn() };
    const exit = vi.fn();
    const clearTimeoutPort = vi.fn(globalThis.clearTimeout.bind(globalThis));
    const handle = installGracefulShutdown({ stop: () => new Promise<void>((_resolve, reject) => { rejectStop = reject; }) }, {
      signals: ['SIGTERM'], timeoutMs: 25, logger,
      process: { on: (_signal, cb) => { listener = cb; }, off: vi.fn(), exit },
      timers: { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: clearTimeoutPort },
    });
    try {
      listener('SIGTERM');
      await vi.advanceTimersByTimeAsync(25);
      expect(exit).toHaveBeenCalledWith(1);
      const secret = 'ghp_' + 'x'.repeat(36);
      const lateFailure = new Error(`database close failed ${secret}`);
      rejectStop(lateFailure);
      await vi.advanceTimersByTimeAsync(0);
      expect(logger.error).toHaveBeenLastCalledWith('[@jini-ai/server] graceful shutdown failed after SIGTERM', 'Error');
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain('database close failed');
      expect(logger.error.mock.lastCall?.[1]).not.toContain(secret);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(clearTimeoutPort).not.toHaveBeenCalled();
    } finally { handle.uninstall(); vi.useRealTimers(); }
  });

  it('keeps timeout logging and exit codes through injected timer/logger ports', async () => {
    vi.useFakeTimers();
    let listener!: (signal: NodeJS.Signals) => void;
    const logger = { error: vi.fn() };
    const exit = vi.fn();
    const clearTimeoutPort = vi.fn(globalThis.clearTimeout.bind(globalThis));
    const handle = installGracefulShutdown({ stop: () => new Promise<void>(() => {}) }, {
      signals: ['SIGTERM'], timeoutMs: 25, logger,
      process: { on: (_signal, cb) => { listener = cb; }, off: vi.fn(), exit },
      timers: { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: clearTimeoutPort },
    });
    try {
      listener('SIGTERM');
      await vi.advanceTimersByTimeAsync(25);
      expect(logger.error).toHaveBeenCalledWith('[@jini-ai/server] graceful shutdown did not complete within 25ms after SIGTERM; forcing exit');
      expect(exit).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledWith(1);
      expect(clearTimeoutPort).not.toHaveBeenCalled();
    } finally { handle.uninstall(); }
  });
});
