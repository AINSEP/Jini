import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createCommandSurface, waitTool } from '../../index.js';

const host = { commands: [], dispatch: () => null };
const names = (surface: { providerTools: readonly { id: string }[] }) => surface.providerTools.map(tool => tool.id);

test('the wait tool joins the command surface only when the host asks for it', async () => {
  assert.equal(names(createCommandSurface(host)).includes(waitTool.name), false);
  const surface = createCommandSurface({ ...host, includeWaitTool: true });
  assert.equal(names(surface).includes(waitTool.name), true);
  const result = await surface.executeTool({ name: 'wait_for', input: { seconds: 0 } });
  assert.notEqual(result.isError, true);
  assert.match(String(result.content), /"waitedSeconds":\s*0/);
});
