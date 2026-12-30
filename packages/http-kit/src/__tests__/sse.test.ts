import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MAX_QUEUED_SSE_EVENTS, type SseEvent } from '@jini-ai/core/contracts/server';
import { createSseChannel, requestedAfterCursor, sendRawApiError } from '../sse.js';

interface TestEvent extends SseEvent {
  readonly payload?: string;
}

function makeRes() {
  const closeListeners: Array<() => void> = [];
  const drainListeners: Array<() => void> = [];
  const finishListeners: Array<() => void> = [];
  const res = {
    write: vi.fn((_chunk: string) => true),
    statusCode: 0,
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    end: vi.fn(() => {
      res.writableEnded = true;
    }),
    destroy: vi.fn(),
    headersSent: false,
    writableEnded: false,
    writableFinished: false,
    on: vi.fn((event: string, listener: () => void) => {
      if (event === 'finish') finishListeners.push(listener);
      if (event === 'close') closeListeners.push(listener);
      if (event === 'drain') drainListeners.push(listener);
    }),
    emitFinish: () => {
      res.writableFinished = true;
      finishListeners.forEach(listener => listener());
    },
    emitClose: () => closeListeners.forEach((listener) => listener()),
    emitDrain: () => drainListeners.forEach((listener) => listener()),
  };
  return res;
}

/** The mock above satisfies the narrow surface `createSseChannel` actually calls (`write`/`status`/`setHeader`/`flushHeaders`/`end`/`on`/`writableEnded`) but not Express's full `Response` type — the same cast `runs.test.ts` avoids only by routing calls through an untyped `any` handler map. */
function asResponse(res: ReturnType<typeof makeRes>): ServerResponse {
  return res as unknown as ServerResponse;
}

const event = (opaqueCursor: string, kind = 'data', payload?: string): TestEvent =>
  payload === undefined ? { opaqueCursor, kind } : { opaqueCursor, kind, payload };

describe('@jini-ai/http-kit — sse — createSseChannel', () => {
  it('buffers enqueued events until open() is called, then flushes them in order', () => {
    const res = makeRes();
    const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
    channel.enqueue({ event: event('1') });
    channel.enqueue({ event: event('2') });
    expect(res.write).not.toHaveBeenCalled();

    channel.open();

    expect(res.statusCode).toBe(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream; charset=utf-8');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache, no-transform');
    expect(res.setHeader).toHaveBeenCalledWith('Connection', 'keep-alive');
    expect(res.flushHeaders).toHaveBeenCalledOnce();
    expect(res.write).toHaveBeenCalledTimes(2);
    expect(res.write).toHaveBeenNthCalledWith(1, 'id: 1\nevent: data\ndata: {"opaqueCursor":"1","kind":"data"}\n\n');
    expect(res.write).toHaveBeenNthCalledWith(2, 'id: 2\nevent: data\ndata: {"opaqueCursor":"2","kind":"data"}\n\n');
  });

  it('writes events live once already open', () => {
    const res = makeRes();
    const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
    channel.open();
    channel.enqueue({ event: event('1') });
    expect(res.write).toHaveBeenCalledTimes(1);
  });

  it('open() is idempotent', () => {
    const res = makeRes();
    const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
    channel.open();
    channel.open();
    expect(res.statusCode).toBe(200);
    expect(res.flushHeaders).toHaveBeenCalledOnce();
  });

  it('a custom formatEvent overrides the default wire format', () => {
    const res = makeRes();
    const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { formatEvent: ({ event: e }) => `custom:${e.opaqueCursor}\n\n` });
    channel.open();
    channel.enqueue({ event: event('42') });
    expect(res.write).toHaveBeenCalledWith('custom:42\n\n');
  });

  it('aborts a pending lookup at the pre-open deadline and leaves the host free to refuse it', async () => {
    vi.useFakeTimers();
    try {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { preOpenDeadlineMs: 20 });
      const lookup = new Promise<void>((_resolve, reject) => {
        const { preOpenSignal } = channel;
        preOpenSignal.addEventListener('abort', () => reject(preOpenSignal.reason), { once: true });
      });
      const refused = expect(lookup).rejects.toMatchObject({
        code: 'SSE_PRE_OPEN_DEADLINE_EXCEEDED',
        message: 'The SSE channel did not open before its pre-open deadline.',
      });
      await Promise.all([refused, vi.advanceTimersByTimeAsync(20)]);
      expect(channel.isClosed()).toBe(true);
      channel.open();
      expect(res.flushHeaders).not.toHaveBeenCalled();
      expect(res.end).not.toHaveBeenCalled();
      expect(res.destroy).not.toHaveBeenCalled();
      const error = { code: 'RUN_NOT_FOUND', message: 'Could not resolve the run before the deadline' };
      sendRawApiError({ res: asResponse(res), status: 504, error });
      expect(res.statusCode).toBe(504);
      expect(res.end).toHaveBeenCalledWith(JSON.stringify({ error }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves an unopened response writable for a coded refusal at the total deadline', () => {
    vi.useFakeTimers();
    try {
      const res = makeRes();
      const channel = createSseChannel({ res: asResponse(res) }, { totalDeadlineMs: 20 });
      vi.advanceTimersByTime(20);
      expect(channel.preOpenSignal.reason).toMatchObject({ code: 'SSE_TOTAL_DEADLINE_EXCEEDED' });
      expect(channel.isClosed()).toBe(true);
      channel.open();
      expect(res.flushHeaders).not.toHaveBeenCalled();
      expect(res.destroy).not.toHaveBeenCalled();
      expect(res.end).not.toHaveBeenCalled();
      const error = { code: 'SSE_TOTAL_DEADLINE_EXCEEDED', message: 'The SSE channel exceeded its total deadline.' };
      sendRawApiError({ res: asResponse(res), status: 504, error });
      expect(res.end).toHaveBeenCalledWith(JSON.stringify({ error }));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['open', 'ending', 'finished', 'disconnected'] as const)(
    'counts setup against the total deadline when the response is %s',
    outcome => {
      vi.useFakeTimers();
      try {
        const res = makeRes();
        const channel = createSseChannel({ res: asResponse(res) }, {
          totalDeadlineMs: 20, preOpenDeadlineMs: 15, deadlineMs: 20,
        });
        vi.advanceTimersByTime(14);
        channel.open();
        if (outcome === 'ending' || outcome === 'finished') channel.end();
        if (outcome === 'finished') res.emitFinish();
        if (outcome === 'disconnected') res.emitClose();
        vi.advanceTimersByTime(5);
        expect(res.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(channel.isClosed()).toBe(true);
        expect(channel.preOpenSignal.aborted).toBe(false);
        expect(res.destroy).toHaveBeenCalledTimes(outcome === 'open' || outcome === 'ending' ? 1 : 0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(['open', 'abandon', 'end', 'disconnect'] as const)('cancels the pre-open timer on %s', action => {
    vi.useFakeTimers();
    try {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { preOpenDeadlineMs: 20 });
      // Each way out of the pre-open phase must cancel its timer.
      if (action === 'disconnect') res.emitClose();
      else channel[action]();
      vi.advanceTimersByTime(20);
      expect(channel.preOpenSignal.aborted).toBe(false);
      expect(channel.isClosed()).toBe(action !== 'open');
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies caller headers and closes a stalled queue at the deadline', async () => {
    const res = makeRes();
    res.write.mockReturnValueOnce(false);
    const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, {
      headers: { 'Cache-Control': 'no-store', 'X-Test': 'stream' },
      deadlineMs: 10,
    });
    const closed = new Promise<void>(resolve => channel.onClose({ callback: resolve }));
    channel.open();
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.setHeader).toHaveBeenCalledWith('X-Test', 'stream');
    channel.enqueue({ event: event('1') });
    channel.enqueue({ event: event('2') });
    channel.end();
    expect(channel.isClosed()).toBe(false);
    await closed;
    res.emitDrain();
    expect(channel.isClosed()).toBe(true);
    expect(res.end).toHaveBeenCalledOnce();
    expect(res.destroy).toHaveBeenCalledOnce();
    expect(res.write).toHaveBeenCalledTimes(1);
  });

  it.each(['unfinished', 'finished', 'disconnected', 'abandoned'] as const)(
    'keeps the hard deadline through end() when the response is %s',
    (outcome) => {
      vi.useFakeTimers();
      try {
        const res = makeRes();
        const channel = createSseChannel({ res: asResponse(res) }, { deadlineMs: 10, hardDeadline: true });
        const callback = vi.fn();
        channel.onClose({ callback });
        channel.open();
        if (outcome === 'abandoned') channel.abandon();
        else channel.end();
        if (outcome === 'finished') res.emitFinish();
        if (outcome === 'disconnected') res.emitClose();
        vi.advanceTimersByTime(9);
        expect(res.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(res.destroy).toHaveBeenCalledTimes(outcome === 'unfinished' ? 1 : 0);
        expect(callback).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('destroys an open response at the hard deadline even without observed backpressure', () => {
    vi.useFakeTimers();
    try {
      const res = makeRes();
      const channel = createSseChannel({ res: asResponse(res) }, { deadlineMs: 10, hardDeadline: true });
      channel.open();
      vi.advanceTimersByTime(10);
      expect(channel.isClosed()).toBe(true);
      expect(res.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('backpressure', () => {
    it('stops draining once res.write reports backpressure, and resumes on drain', () => {
      const res = makeRes();
      res.write.mockReturnValueOnce(false); // first write reports backpressure
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.open();
      channel.enqueue({ event: event('1') });
      channel.enqueue({ event: event('2') });
      // Only the first event was written; the second is queued behind backpressure.
      expect(res.write).toHaveBeenCalledTimes(1);

      res.emitDrain();
      expect(res.write).toHaveBeenCalledTimes(2);
    });
  });

  describe('large backlog', () => {
    const writtenCursors = (res: ReturnType<typeof makeRes>) =>
      res.write.mock.calls.map(([chunk]) => chunk.slice('id: '.length, chunk.indexOf('\n')));

    it('keeps order across repeated backpressure with events added mid-drain, without shifting the queue', () => {
      const res = makeRes();
      let budget = 0;
      res.write.mockImplementation(() => --budget > 0);
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { maxQueuedEvents: 20_000 });
      for (let i = 0; i < 10_000; i += 1) channel.enqueue({ event: event(String(i)) });
      // `vi.spyOn` itself uses arrays, so the built-in is wrapped by hand.
      const shift = Array.prototype.shift;
      let backlogShifts = 0;
      Array.prototype.shift = function (this: unknown[]) {
        if (this.length > 1_000) backlogShifts += 1;
        return shift.call(this);
      };
      let next = 10_000;
      try {
        budget = 3;
        channel.open();
        while (res.write.mock.calls.length < next) {
          if (next < 10_500) channel.enqueue({ event: event(String(next++)) });
          budget = 700;
          res.emitDrain();
        }
      } finally {
        Array.prototype.shift = shift;
      }
      expect(backlogShifts).toBe(0);
      expect(writtenCursors(res)).toEqual(Array.from({ length: next }, (_, i) => String(i)));
    });

    it('counts only unwritten events against maxQueuedEvents', () => {
      const res = makeRes();
      res.write.mockReturnValue(false);
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { maxQueuedEvents: 5 });
      for (let i = 0; i < 5; i += 1) channel.enqueue({ event: event(String(i)) });
      channel.open(); // writes 0, leaving four pending
      res.emitDrain(); // writes 1, leaving three pending
      channel.enqueue({ event: event('5') });
      channel.enqueue({ event: event('6') });
      expect(channel.isClosed()).toBe(false);
      channel.enqueue({ event: event('7') });
      expect(channel.isClosed()).toBe(true);
      expect(writtenCursors(res)).toEqual(['0', '1']);
    });
  });

  describe('overflow (SEC-006)', () => {
    it('ends the channel once the queue exceeds maxQueuedEvents, without writing the excess', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { maxQueuedEvents: 2 });
      // Never opened — events accumulate unbounded-queue-guarded even pre-header.
      channel.enqueue({ event: event('1') });
      channel.enqueue({ event: event('2') });
      expect(channel.isClosed()).toBe(false);
      channel.enqueue({ event: event('3') });
      expect(channel.isClosed()).toBe(true);
      expect(res.end).toHaveBeenCalledOnce();
    });

    it('defaults maxQueuedEvents to 1000', () => {
      expect(DEFAULT_MAX_QUEUED_SSE_EVENTS).toBe(1000);
    });

    it('a further enqueue after closed-by-overflow is a silent no-op', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { maxQueuedEvents: 1 });
      channel.enqueue({ event: event('1') });
      channel.enqueue({ event: event('2') }); // overflow, closes
      res.end.mockClear();
      channel.enqueue({ event: event('3') });
      expect(res.end).not.toHaveBeenCalled();
    });
  });

  describe('isEndEvent auto-close', () => {
    it('ends the channel immediately after writing an event isEndEvent flags, without draining events queued behind it', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { isEndEvent: ({ event: e }) => e.kind === 'end' });
      channel.open();
      channel.enqueue({ event: event('1', 'end') });
      channel.enqueue({ event: event('2', 'data') });
      expect(res.write).toHaveBeenCalledTimes(1);
      expect(res.end).toHaveBeenCalledOnce();
      expect(channel.isClosed()).toBe(true);
    });

    it('never auto-closes when isEndEvent is omitted', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.open();
      channel.enqueue({ event: event('1', 'end') });
      expect(channel.isClosed()).toBe(false);
    });
  });

  describe('write failures', () => {
    it('still closes and releases subscriptions when the write error reporter throws', () => {
      const res = makeRes();
      const failure = new Error('write failed');
      res.write.mockImplementationOnce(() => { throw failure; });
      const onWriteError = vi.fn(() => { throw new Error('report failed'); });
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { onWriteError });
      const release = vi.fn();
      channel.onClose({ callback: release });
      channel.open();
      expect(() => channel.enqueue({ event: event('1') })).not.toThrow();
      expect(onWriteError).toHaveBeenCalledWith({ error: failure });
      expect(channel.isClosed()).toBe(true);
      expect(release).toHaveBeenCalledOnce();
      expect(res.end).toHaveBeenCalledOnce();
    });

    it('ends the channel and calls onWriteError when res.write throws', () => {
      const res = makeRes();
      const boom = new Error('socket hang up');
      res.write.mockImplementationOnce(() => {
        throw boom;
      });
      const onWriteError = vi.fn();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) }, { onWriteError });
      channel.open();
      channel.enqueue({ event: event('1') });
      expect(onWriteError).toHaveBeenCalledWith({ error: boom });
      expect(channel.isClosed()).toBe(true);
      expect(res.end).toHaveBeenCalledOnce();
    });

    it('a write failure is silent (no throw back to the caller) when onWriteError is omitted', () => {
      const res = makeRes();
      res.write.mockImplementationOnce(() => {
        throw new Error('boom');
      });
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.open();
      expect(() => channel.enqueue({ event: event('1') })).not.toThrow();
    });
  });

  describe('client disconnect', () => {
    it("res's own 'close' event marks the channel closed without calling res.end()", () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      res.emitClose();
      expect(channel.isClosed()).toBe(true);
      expect(res.end).not.toHaveBeenCalled();
    });

    it('is observable via isClosed() before open() was ever called (e.g. disconnect during an async subscribe)', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      expect(channel.isClosed()).toBe(false);
      res.emitClose();
      expect(channel.isClosed()).toBe(true);
    });
  });

  describe('abandon()', () => {
    it('marks the channel closed and runs onClose callbacks, without touching res at all', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      const onClose = vi.fn();
      channel.onClose({ callback: onClose });
      channel.abandon();
      expect(channel.isClosed()).toBe(true);
      expect(onClose).toHaveBeenCalledOnce();
      expect(res.end).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(0);
    });

    it('is idempotent, matching end()', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      const onClose = vi.fn();
      channel.onClose({ callback: onClose });
      channel.abandon();
      channel.abandon();
      expect(onClose).toHaveBeenCalledOnce();
    });

    it('leaves res untouched even if the channel was already opened (a caller choosing to abandon after open is still safe, just unusual)', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.open();
      channel.abandon();
      expect(res.end).not.toHaveBeenCalled();
      expect(channel.isClosed()).toBe(true);
    });
  });

  describe('end()', () => {
    it('P11: drains events queued behind backpressure before ending the response', () => {
      const res = makeRes();
      res.write.mockReturnValueOnce(false);
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.open();
      channel.enqueue({ event: event('1') });
      channel.enqueue({ event: event('2') });
      expect(res.write).toHaveBeenCalledTimes(1);

      channel.end();

      expect(res.end).not.toHaveBeenCalled();
      res.emitDrain();
      expect(res.write.mock.calls).toEqual([
        ['id: 1\nevent: data\ndata: {"opaqueCursor":"1","kind":"data"}\n\n'],
        ['id: 2\nevent: data\ndata: {"opaqueCursor":"2","kind":"data"}\n\n'],
      ]);
      expect(res.end).toHaveBeenCalledOnce();
      expect(channel.isClosed()).toBe(true);
    });

    it('is idempotent and safe to call multiple times', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.open();
      channel.end();
      channel.end();
      expect(res.end).toHaveBeenCalledOnce();
    });

    it('does not call res.end() a second time if the response already ended itself', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.open();
      res.writableEnded = true;
      channel.end();
      expect(res.end).not.toHaveBeenCalled();
      expect(channel.isClosed()).toBe(true);
    });
  });

  describe('onClose', () => {
    it('invokes every registered callback exactly once when the channel closes', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      const cb1 = vi.fn();
      const cb2 = vi.fn();
      channel.onClose({ callback: cb1 });
      channel.onClose({ callback: cb2 });
      channel.end();
      channel.end();
      expect(cb1).toHaveBeenCalledOnce();
      expect(cb2).toHaveBeenCalledOnce();
    });

    it('invokes a callback registered after the channel already closed immediately, synchronously', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      channel.end();
      const cb = vi.fn();
      channel.onClose({ callback: cb });
      expect(cb).toHaveBeenCalledOnce();
    });

    it('a callback that calls onClose again during the close sweep is not invoked twice and does not corrupt the sweep', () => {
      const res = makeRes();
      const channel = createSseChannel<TestEvent>({ res: asResponse(res) });
      const late = vi.fn();
      const reentrant = vi.fn(() => channel.onClose({ callback: late }));
      channel.onClose({ callback: reentrant });
      channel.end();
      expect(reentrant).toHaveBeenCalledOnce();
      expect(late).toHaveBeenCalledOnce();
    });
  });
});

describe('@jini-ai/http-kit — sse — requestedAfterCursor', () => {
  it('prefers the Last-Event-ID header over the afterCursor query parameter', () => {
    const req = { get: (name: string) => (name === 'last-event-id' ? 'cursor-header' : undefined), query: { afterCursor: 'cursor-query' } };
    expect(requestedAfterCursor(req)).toBe('cursor-header');
  });

  it('falls back to the afterCursor query parameter when the header is absent', () => {
    const req = { get: () => undefined, query: { afterCursor: 'cursor-query' } };
    expect(requestedAfterCursor(req)).toBe('cursor-query');
  });

  it('returns null when neither is present', () => {
    const req = { get: () => undefined, query: {} };
    expect(requestedAfterCursor(req)).toBeNull();
  });

  it('ignores an empty-string header, falling back to the query parameter', () => {
    const req = { get: () => '', query: { afterCursor: 'cursor-query' } };
    expect(requestedAfterCursor(req)).toBe('cursor-query');
  });

  it('ignores a non-string or empty-string afterCursor query value', () => {
    expect(requestedAfterCursor({ get: () => undefined, query: { afterCursor: 42 } })).toBeNull();
    expect(requestedAfterCursor({ get: () => undefined, query: { afterCursor: '' } })).toBeNull();
  });
});

describe('@jini-ai/http-kit — sse — sendRawApiError', () => {
  it('writes the status and the standard { error } JSON envelope onto a raw Node response', async () => {
    const error = { code: 'RUN_NOT_FOUND', message: 'No run with that id', retryable: false, details: { runId: 'run-9' } };
    const server = createServer((_req, res) => { sendRawApiError({ res, status: 404, error }); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/api/runs/run-9/events`);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(await response.json()).toEqual({ error });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
