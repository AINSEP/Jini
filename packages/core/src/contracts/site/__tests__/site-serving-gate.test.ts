import { expect, it, vi } from 'vitest';
import { dispatchSiteServingGate, mountSiteServingGate } from '../site-serving-gate.js';

it('exempts admin paths before status reads and blocks an ordinary public slug', async () => {
  const readStatus = vi.fn(async () => 'BLOCKED_PENDING_RECOVERY' as const);
  const required = { exactPaths: new Set(['/admin']), prefixes: ['/admin/'], readStatus };
  const serve = vi.fn(); const blocked = vi.fn(); const failure = vi.fn();
  await dispatchSiteServingGate({ ...required, path: '/admin/settings', serve, blocked, failure });
  expect(serve).toHaveBeenCalledOnce(); expect(blocked).not.toHaveBeenCalled();
  expect(readStatus).not.toHaveBeenCalled();
  await dispatchSiteServingGate({ ...required, path: '/admin-news', serve, blocked, failure });
  expect(blocked).toHaveBeenCalledOnce(); expect(serve).toHaveBeenCalledOnce();
  expect(failure).not.toHaveBeenCalled();
  expect(readStatus).toHaveBeenCalledTimes(1);
});

it('dispatches exact and prefix skips without reading status', async () => {
  const readStatus = vi.fn(async () => 'BLOCKED_PENDING_RECOVERY' as const);
  const serve = vi.fn(); const blocked = vi.fn(); const failure = vi.fn();
  const required = { exactPaths: new Set(['/recovery']), prefixes: ['/recovery/'], readStatus, serve, blocked, failure };
  await dispatchSiteServingGate({ ...required, path: '/recovery' });
  await dispatchSiteServingGate({ ...required, path: '/recovery/status' });
  expect(readStatus).not.toHaveBeenCalled(); expect(serve).toHaveBeenCalledTimes(2);
  expect(blocked).not.toHaveBeenCalled(); expect(failure).not.toHaveBeenCalled();
});

it('reads once and dispatches the blocked reply without serving', async () => {
  const readStatus = vi.fn(async () => 'BLOCKED_PENDING_RECOVERY' as const);
  const serve = vi.fn(); const blocked = vi.fn(); const failure = vi.fn();
  await dispatchSiteServingGate({ path: '/recovery-news', exactPaths: new Set(['/recovery']), prefixes: ['/recovery/'], readStatus, serve, blocked, failure });
  expect(readStatus).toHaveBeenCalledTimes(1); expect(blocked).toHaveBeenCalledOnce();
  expect(serve).not.toHaveBeenCalled(); expect(failure).not.toHaveBeenCalled();
});

it('forwards status-store rejection before either reply', async () => {
  const error = new Error('status unavailable');
  const readStatus = vi.fn(async () => { throw error; });
  const serve = vi.fn(); const blocked = vi.fn(); const failure = vi.fn();
  await dispatchSiteServingGate({ path: '/page', exactPaths: new Set(), prefixes: [], readStatus, serve, blocked, failure });
  expect(readStatus).toHaveBeenCalledTimes(1); expect(failure).toHaveBeenCalledWith(error);
  expect(serve).not.toHaveBeenCalled(); expect(blocked).not.toHaveBeenCalled();
});

it('serves public traffic while a migration is only pending', async () => {
  const readStatus = vi.fn(async () => 'PENDING_MIGRATION' as const);
  const serve = vi.fn();
  const blocked = vi.fn();
  const failure = vi.fn();
  await dispatchSiteServingGate({ path: '/news', exactPaths: new Set(), prefixes: [], readStatus, serve, blocked, failure });
  expect(readStatus.mock.calls).toEqual([[]]);
  expect(serve.mock.calls).toEqual([[]]);
  expect(blocked.mock.calls).toEqual([]);
  expect(failure.mock.calls).toEqual([]);
});

it('mounts through host ports, keeps recovery open, and forwards a rejected store read', async () => {
  type Handler = (request: { path: string }, response: object, next: (error?: unknown) => void) => Promise<void>;
  let handler: Handler | undefined;
  const failure = new Error('locked');
  const readStatus = vi.fn(async () => 'BLOCKED_PENDING_RECOVERY' as const);
  const blocked = vi.fn(); const next = vi.fn(); const response = {};
  mountSiteServingGate({ mount: (registered: Handler) => { handler = registered; },
    requestPath: ({ request }) => request.path, blocked, exactPaths: new Set(['/recovery']), prefixes: ['/recovery/'], readStatus });
  await handler!({ path: '/recovery/resolve' }, response, next);
  expect(readStatus).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledWith();
  next.mockClear();
  await handler!({ path: '/recovery-news' }, response, next);
  expect(blocked).toHaveBeenCalledWith({ response });
  expect(next).not.toHaveBeenCalled();
  readStatus.mockRejectedValueOnce(failure);
  await handler!({ path: '/public' }, response, next);
  expect(next).toHaveBeenCalledWith(failure);
  expect(blocked).toHaveBeenCalledTimes(1);
});
