import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import { buildContentDuplicationAgentToolCatalog } from '../agent-tools.js';
import { buildContentDuplicationRegistrations } from '../tool-registrations.js';

test('BUG J-B31: an empty overrides array is rejected instead of copying content', async () => {
  let copies = 0;
  const [tool] = buildContentDuplicationRegistrations(
    { workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'grant' }) },
    {
      listResourceHandlers: () => [{ resource: 'form', build: () => ({
        permission: 'form.write', duplicate: async () => ({ copy: ++copies }),
      }) }],
      catalog: buildContentDuplicationAgentToolCatalog({ readToolName: 'content_read' }),
      withPluginHookRefusals: ({ handlers }) => handlers,
    },
  );
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'agent' }, run: { id: 'run' },
    signal: new AbortController().signal, input: { resource: 'form', id: 'source', overrides: [] } };

  await assert.rejects(tool!.handler(ctx), { name: 'ToolInputError', message: "'overrides' must be an object" });
  assert.equal(copies, 0);
});
