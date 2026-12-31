import type { ToolRegistration } from '@jini-ai/core';

import { createScreenPreference, type ScreenSettingStorage } from '@jini-ai/chat/core';
import { createDurableJsonFile, createNodeDurableJsonPorts } from '@jini-ai/platform/fs/durable-json';
import { join } from 'node:path';

function storedPreference(dataDir: string): ScreenSettingStorage {
  const file = createDurableJsonFile({
    ...createNodeDurableJsonPorts({}),
    filePath: join(dataDir, 'chat-screens.json'),
    notices: { prefix: 'Reply screens', lockTimeout: () => 'Could not save the screen setting.' },
  });
  return {
    read() {
      const result = file.read({});
      return result.state === 'ok' && typeof result.value === 'boolean' ? result.value : undefined;
    },
    write: enabled => file.write({ value: enabled }),
  };
}

/** Local playground preference, reset when the daemon exits. */
function memoryPreference(): ScreenSettingStorage {
  let value: boolean | undefined;
  return { read: () => value, write: enabled => { value = enabled; } };
}

export function createScreenSetting({ storage, dataDir, defaultEnabled = false }: {
  storage?: ScreenSettingStorage; dataDir?: string; defaultEnabled?: boolean;
} = {}) {
  const { read, write } = createScreenPreference({
    storage: storage ?? (dataDir ? storedPreference(dataDir) : memoryPreference()), defaultEnabled,
  });
  const tool: ToolRegistration = {
    descriptor: {
      id: 'chat_screens',
      description: 'Read the playground interactive reply screen setting. Pass enabled to change it for subsequent turns.',
      inputSchema: { type: 'object', properties: { enabled: { type: 'boolean' } }, additionalProperties: false },
    },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => {
      const next = (input as { enabled?: unknown } | undefined)?.enabled;
      if (typeof next === 'boolean') write(next);
      return read();
    },
  };
  return { read, tool };
}
