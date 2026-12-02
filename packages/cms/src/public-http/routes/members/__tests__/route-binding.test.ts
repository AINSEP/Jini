import { expect, it, vi } from 'vitest';
import { memberPreflightApp } from '../route-binding.js';

it('keeps one host registration, forwards the request and preserves the live app prototype', () => {
  type Handler = (req: { id: string }, res: object, next: () => void) => unknown;
  let registered: Handler | undefined;
  const app = { state: 'before', post: vi.fn((path: string, handler: Handler) => { registered = handler; }) };
  const preflight = vi.fn((request: { req: { id: string }; res: object }, run: () => unknown) => run());
  const view = memberPreflightApp({ app, method: 'post', register: app.post, preflight });
  const handler = vi.fn(() => 'handled');
  view.post('/verify', handler);
  expect(app.post).toHaveBeenCalledTimes(1);
  expect(app.post.mock.calls[0]![0]).toBe('/verify');
  expect(view).not.toBe(app);
  expect(Object.getPrototypeOf(view)).toBe(app);
  app.state = 'after';
  expect(view.state).toBe('after');
  const req = { id: 'request' }; const res = {}; const next = vi.fn();
  expect(registered!(req, res, next)).toBe('handled');
  expect(preflight).toHaveBeenCalledWith({ req, res }, expect.any(Function));
  expect(handler).toHaveBeenCalledWith(req, res, next);
});

it('does not invoke the route or next when the preflight refuses', () => {
  type Handler = (req: object, res: object, next: () => void) => unknown;
  let registered: Handler | undefined;
  const app = { post: (path: string, handler: Handler) => { registered = handler; } };
  const view = memberPreflightApp({ app, method: 'post', register: app.post, preflight: () => undefined });
  const handler = vi.fn(); const next = vi.fn();
  view.post('/unlink', handler);
  registered!({}, {}, next);
  expect(handler).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});
