import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { bindProcessFatalEvents, installProcessFatalHandlers } from '../process.js';

type Fault = { error: unknown; step: string };

function createEvents(): EventEmitter {
  return new EventEmitter();
}

describe('bindProcessFatalEvents', () => {
  it('binds each listener to its own event by identity and forwards the payload', () => {
    const events = createEvents();
    const uncaught = vi.fn<(error: unknown) => void>();
    const rejected = vi.fn<(error: unknown) => void>();

    bindProcessFatalEvents({ events, uncaught, rejected });

    const uncaughtListeners = events.listeners('uncaughtException');
    const rejectedListeners = events.listeners('unhandledRejection');
    expect(uncaughtListeners).toHaveLength(1);
    expect(uncaughtListeners[0]).toBe(uncaught);
    expect(rejectedListeners).toHaveLength(1);
    expect(rejectedListeners[0]).toBe(rejected);

    const first = new Error('uncaught');
    const second = new Error('rejected');
    events.emit('uncaughtException', first);
    events.emit('unhandledRejection', second);
    expect(uncaught).toHaveBeenCalledWith(first);
    expect(rejected).toHaveBeenCalledWith(second);
  });

  it('unsubscribes only the bound listeners and preserves unrelated sentinels', () => {
    const events = createEvents();
    const sentinelUncaught = vi.fn<(error: unknown) => void>();
    const sentinelRejected = vi.fn<(error: unknown) => void>();
    events.on('uncaughtException', sentinelUncaught);
    events.on('unhandledRejection', sentinelRejected);
    const uncaught = vi.fn<(error: unknown) => void>();
    const rejected = vi.fn<(error: unknown) => void>();

    const unsubscribe = bindProcessFatalEvents({ events, uncaught, rejected });
    unsubscribe();

    const uncaughtListeners = events.listeners('uncaughtException');
    const rejectedListeners = events.listeners('unhandledRejection');
    expect(uncaughtListeners).toHaveLength(1);
    expect(uncaughtListeners[0]).toBe(sentinelUncaught);
    expect(rejectedListeners).toHaveLength(1);
    expect(rejectedListeners[0]).toBe(sentinelRejected);

    events.emit('uncaughtException', new Error('after unsubscribe'));
    events.emit('unhandledRejection', new Error('after unsubscribe'));
    expect(uncaught).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(sentinelUncaught).toHaveBeenCalledTimes(1);
    expect(sentinelRejected).toHaveBeenCalledTimes(1);
  });
});

describe('installProcessFatalHandlers', () => {
  it.each([
    ['uncaughtException', 'Uncaught exception'],
    ['unhandledRejection', 'Unhandled rejection'],
  ] as const)('reports %s with the %s step, the exact error, and one exit', (eventName, step) => {
    const events = createEvents();
    const exit = vi.fn<(args: { code: number }) => void>();
    const onFatal = vi.fn<(fault: Fault) => void>();

    installProcessFatalHandlers({ events, exit }, { onFatal });

    const error = new Error(eventName);
    events.emit(eventName, error);

    expect(onFatal).toHaveBeenCalledTimes(1);
    const fault = onFatal.mock.calls[0]?.[0];
    expect(fault?.error).toBe(error);
    expect(fault?.step).toBe(step);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith({ code: 1 });

    events.emit(eventName === 'uncaughtException' ? 'unhandledRejection' : 'uncaughtException', new Error('late'));
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('detaches both listeners before reporting the fault', () => {
    const events = createEvents();
    const exit = vi.fn<(args: { code: number }) => void>();
    const observations: Array<[number, number]> = [];
    const onFatal = vi.fn<(fault: Fault) => void>(() => {
      observations.push([events.listenerCount('uncaughtException'), events.listenerCount('unhandledRejection')]);
    });

    installProcessFatalHandlers({ events, exit }, { onFatal });
    events.emit('uncaughtException', new Error('boom'));

    expect(observations).toEqual([[0, 0]]);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('ignores repeated and reentrant direct fatal calls', () => {
    const events = createEvents();
    const exit = vi.fn<(args: { code: number }) => void>();
    let handler: ReturnType<typeof installProcessFatalHandlers>;
    const onFatal = vi.fn<(fault: Fault) => void>(() => {
      handler.fatal({ error: new Error('reentrant'), step: 'Reentrant' });
    });

    handler = installProcessFatalHandlers({ events, exit }, { onFatal });

    const first = { error: new Error('first'), step: 'First' };
    handler.fatal(first);
    handler.fatal({ error: new Error('second'), step: 'Second' });

    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal.mock.calls[0]?.[0]).toBe(first);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('propagates a reporting error unchanged after exiting exactly once', () => {
    const events = createEvents();
    const exit = vi.fn<(args: { code: number }) => void>();
    const failure = new Error('report failed');
    const onFatal = vi.fn<(fault: Fault) => void>(() => {
      throw failure;
    });
    const handler = installProcessFatalHandlers({ events, exit }, { onFatal });

    let caught: unknown;
    try {
      handler.fatal({ error: new Error('boom'), step: 'Uncaught exception' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(failure);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith({ code: 1 });
    expect(events.listenerCount('uncaughtException')).toBe(0);
    expect(events.listenerCount('unhandledRejection')).toBe(0);
  });

  it('stops event reports after an explicit uninstall', () => {
    const events = createEvents();
    const exit = vi.fn<(args: { code: number }) => void>();
    const onFatal = vi.fn<(fault: Fault) => void>();
    const handler = installProcessFatalHandlers({ events, exit }, { onFatal });

    handler.uninstall();
    events.emit('uncaughtException', new Error('late'));
    events.emit('unhandledRejection', new Error('later'));

    expect(onFatal).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it('still reports a direct fatal call after uninstall, which only detaches events', () => {
    const events = createEvents();
    const exit = vi.fn<(args: { code: number }) => void>();
    const onFatal = vi.fn<(fault: Fault) => void>();
    const handler = installProcessFatalHandlers({ events, exit }, { onFatal });

    handler.uninstall();
    const fault = { error: new Error('direct'), step: 'Direct' };
    handler.fatal(fault);

    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal.mock.calls[0]?.[0]).toBe(fault);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
