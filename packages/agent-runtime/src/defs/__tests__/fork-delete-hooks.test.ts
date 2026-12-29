/** Kilo and MiMo Code take the same delete plugin as OpenCode, staged the way each one documents. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createKiloDeleteHook, createMimoDeleteHook } from '../opencode/delete-hook.js';
import { strategiesForDef } from '../../runtime-strategies.js';
import { kiloAgentDef } from '../kilo/index.js';
import { mimoAgentDef } from '../mimo/index.js';

describe.each([
  ['Kilo', createKiloDeleteHook, 'KILO_CONFIG_CONTENT'],
  ['MiMo Code', createMimoDeleteHook, 'MIMOCODE_CONFIG_CONTENT'],
])('%s delete hook', (_name, createHook, variable) => {
  it('adds a plugin module after the ones the person configured, and removes it on close', async () => {
    const hook = createHook();
    const env = await hook.prepare({ [variable]: JSON.stringify({ model: 'theirs', plugin: ['their-plugin'] }) });
    const config = JSON.parse(env[variable]!) as { model: string; plugin: string[] };
    expect(config.model).toBe('theirs');
    expect(config.plugin).toEqual(['their-plugin', expect.stringContaining('delete-plugin.mjs')]);
    expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    const entry = fileURLToPath(config.plugin[1]!);
    expect(await readFile(entry, 'utf8')).toContain("export default { id: 'jini-delete-approval', server: context => plugin(context,");
    expect(hook.isReady()).toBe(false);
    await hook.close();
    await expect(readFile(entry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to stage over configuration it cannot read', async () => {
    const hook = createHook();
    await expect(hook.prepare({ [variable]: '{"plugin":"not-a-list"}' })).rejects.toThrow('cannot load the delete approval hook');
    await hook.close();
  });
});

it.each([kiloAgentDef, mimoAgentDef])('$id can hold deletes in a one-shot run and in an ACP session', def => {
  const strategies = strategiesForDef({ def });
  expect(strategies.nativeDeleteProcess).toBeTypeOf('function');
  expect(strategies.liveChatWire?.nativeDeleteApproval).toBe('live-only');
});
