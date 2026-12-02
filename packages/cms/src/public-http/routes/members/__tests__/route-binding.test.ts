import { expect, it, vi } from 'vitest';
import { memberPreflightApp } from '../route-binding.js';

it('returns a callable registrar that keeps one host registration and forwards request and result', () => {
  type Handler = (req: { id: string }, res: object, next: () => void) => unknown;
  let registered: Handler | undefined;
  const register = vi.fn(({ handler }: { path: string; handler: Handler }) => { registered = handler; return 'registered'; });
  const preflight = vi.fn((request: { req: { id: string }; res: object }, run: () => unknown) => run());
  const mount = memberPreflightApp({ register, preflight });
  const handler = vi.fn(() => 'handled');
  expect(typeof mount).toBe('function');
  expect(mount({ path: '/verify', handler })).toBe('registered');
  expect(register).toHaveBeenCalledOnce();
  expect(register.mock.calls[0]![0].path).toBe('/verify');
  const req = { id: 'request' }; const res = {}; const next = vi.fn();
  expect(registered!(req, res, next)).toBe('handled');
  expect(preflight).toHaveBeenCalledWith({ req, res }, expect.any(Function));
  expect(handler).toHaveBeenCalledWith(req, res, next);
});

it('does not invoke the route or next when the preflight refuses', () => {
  type Handler = (req: object, res: object, next: () => void) => unknown;
  let registered: Handler | undefined;
  const register = ({ handler }: { path: string; handler: Handler }) => { registered = handler; };
  const mount = memberPreflightApp({ register, preflight: () => undefined });
  const handler = vi.fn(); const next = vi.fn();
  mount({ path: '/unlink', handler });
  registered!({}, {}, next);
  expect(handler).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});
