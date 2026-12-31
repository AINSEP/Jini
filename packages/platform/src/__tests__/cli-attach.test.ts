import { expect, it, vi } from 'vitest';
import { attachCliSession } from '../index.js';

it('resumes at the requested cursor and detaches the same sink once', () => {
  const service = { attach: vi.fn(() => 'attached' as const), detach: vi.fn() };
  const sink = { send: vi.fn(), end: vi.fn() };
  const session = attachCliSession({ service, id: 'cli', sink }, { lastEventId: 7 });
  expect(service.attach).toHaveBeenCalledWith('cli', 7, sink);
  session.dispose();
  session.dispose();
  expect(service.detach.mock.calls).toEqual([['cli', sink]]);
});
