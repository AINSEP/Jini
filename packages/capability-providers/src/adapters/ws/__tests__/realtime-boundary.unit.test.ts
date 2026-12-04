import { EventEmitter } from 'node:events';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { expect, it, vi } from 'vitest';
import type { WebSocketServer } from 'ws';
import { createWebSocketRealtimeProvider } from '../index.js';

function fixture() {
  const server = new EventEmitter();
  const record = vi.fn<ErrorReporter['record']>(() => ({ errorId: 'ERR-AAAA-BBBB-CCCC-0001' }));
  const { provider } = createWebSocketRealtimeProvider({ wsOptions: {} }, {
    createServer: () => server as unknown as WebSocketServer, reporter: { record },
  });
  return { server, provider, record };
}

it('handles a native server bind error with one report', () => {
  const { server, record } = fixture();
  const error = Object.assign(new Error('bind failed'), { code: 'EADDRINUSE' });
  expect(() => server.emit('error', error)).not.toThrow();
  expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: 'Handle realtime server error', operation: 'realtime.websocket' });
});

it.each([false, true])('delivers the exact publication after a subscriber fault (async: %s)', async asynchronous => {
  const { server, provider, record } = fixture();
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() });
  server.emit('connection', socket);
  socket.emit('message', '{"type":"subscribe","channel":"updates"}');
  const error = new Error('subscriber failed');
  const healthy = vi.fn();
  provider.subscribe({ channel: 'updates', handler: () => {
    if (asynchronous) return Promise.reject(error);
    throw error;
  } });
  provider.subscribe({ channel: 'updates', handler: healthy });
  await provider.publish({ channel: 'updates', event: { ready: true } });
  expect(healthy).toHaveBeenCalledExactlyOnceWith({ event: { ready: true } });
  expect(socket.send).toHaveBeenCalledExactlyOnceWith('{"type":"event","channel":"updates","event":{"ready":true}}');
  expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: 'Deliver realtime publication', operation: 'realtime.websocket' });
});

it('reports a socket error and removes its subscriptions on close', async () => {
  const { server, provider, record } = fixture();
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() });
  server.emit('connection', socket);
  socket.emit('message', '{"type":"subscribe","channel":"updates"}');
  const error = new Error('socket unavailable');
  socket.emit('error', error);
  socket.emit('close');
  await provider.publish({ channel: 'updates', event: { ready: true } });
  expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: 'Handle realtime socket error', operation: 'realtime.websocket' });
  expect(socket.send).not.toHaveBeenCalled();
});
