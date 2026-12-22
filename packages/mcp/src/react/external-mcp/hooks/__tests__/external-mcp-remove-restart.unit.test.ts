import { expect, it, vi } from 'vitest';
import { removeSource } from '../external-mcp-source-actions.js';

it.each([false, true])('asks for a restart after a delete only when the server does (%s)', async restartRequired => {
  const setRestartRequired = vi.fn();
  const port = { deleteExternalMcpServer: async () => ({ removed: true as const, restartRequired }) };
  await removeSource({ id: 'one', port: port as never, lastKnown: { current: new Map() }, setRestartRequired });
  expect(setRestartRequired.mock.calls).toEqual(restartRequired ? [[true]] : []);
});
