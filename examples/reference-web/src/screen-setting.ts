import type { ToolRegistration } from '@jini-ai/core';

/** Local playground preference, reset when the daemon exits. */
export function createScreenSetting() {
  let enabled = false;
  const read = () => ({ enabled });
  const tool: ToolRegistration = {
    descriptor: {
      id: 'chat_screens',
      description: 'Read the playground interactive reply screen setting. Pass enabled to change it for subsequent turns.',
      inputSchema: { type: 'object', properties: { enabled: { type: 'boolean' } }, additionalProperties: false },
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => {
      const next = (input as { enabled?: unknown } | undefined)?.enabled;
      if (typeof next === 'boolean') enabled = next;
      return read();
    },
  };
  return { read, tool };
}
