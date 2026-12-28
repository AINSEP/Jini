import { describe, expect, it, vi } from 'vitest';

import { asyncRoute } from '../async-route.js';

async function forwarded(rejection: unknown) {
  const next = vi.fn();
  const handler = async () => { throw rejection; };
  const route = asyncRoute({ handler });
  expect(route.handler).toBe(handler);
  route({} as never, {} as never, next);
  await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
  return next.mock.calls[0]?.[0] as Error;
}

describe('asyncRoute', () => {
  it('forwards a rejection to next', async () => {
    const error = new Error('boom');
    expect(await forwarded(error)).toBe(error);
  });

  it.each([undefined, null, '', 0, 'route', 'router'])('turns a rejection of %s into an error', async (rejection) => {
    expect(await forwarded(rejection)).toBeInstanceOf(Error);
  });

  it('does not call next when the handler settles', async () => {
    const next = vi.fn();
    const handler = vi.fn(async () => {});
    asyncRoute({ handler })({} as never, {} as never, next);
    await Promise.resolve();
    expect(handler).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });
});
