import { expect, it } from 'vitest';
import { createAcpServerNotices } from '../acp-server-notices.js';

it('warns once per tool server and durable session until that server is admitted', () => {
  const warn = createAcpServerNotices();
  const first = { agentId: 'agent', sessionId: 'one', name: 'tools', unavailable: true };
  expect(warn(first)).toBe(true);
  expect(warn(first)).toBe(false);
  expect(warn({ ...first, name: 'other-tools' })).toBe(true);
  expect(warn({ ...first, sessionId: 'two' })).toBe(true);
  expect(warn({ ...first, unavailable: false })).toBe(false);
  expect(warn(first)).toBe(true);
  expect(warn({ ...first, name: 'other-tools' })).toBe(false);
});
