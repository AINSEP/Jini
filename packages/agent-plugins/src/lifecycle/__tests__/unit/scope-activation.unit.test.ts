import { afterEach, describe, expect, test } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ACTIVATIONS_FILENAME, createAgentPluginActivations } from '../../activation.js';
import { AgentPluginScopeActivationsUnreadableError, SCOPE_ACTIVATIONS_FILENAME } from '../../scope-activation.js';
import type { FilesystemPort } from '../../ports.js';
import { ports } from '../test-support.js';
import { forceRemove } from '../fixtures/force-remove.js';

const temporaries: string[] = [];
afterEach(async () => { for (const dir of temporaries.splice(0)) await forceRemove(dir); });
async function workspace(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'scope-activation-')));
  temporaries.push(dir);
  return dir;
}

const { filesystem, fileLock, clock, ids, process: processPort } = ports;
const api = createAgentPluginActivations({ filesystem, fileLock, clock, ids, process: processPort });
const read = (root: string, name: string) => fs.readFile(path.join(root, name), 'utf8');
const off = (root: string, pluginScope: string, pluginId: string) =>
  api.setScopeAgentPluginEnabled({ workspaceRoot: root, pluginScope, pluginId, enabled: false, actor: 'operator' });
const on = (root: string, pluginScope: string, pluginId: string) =>
  api.setScopeAgentPluginEnabled({ workspaceRoot: root, pluginScope, pluginId, enabled: true, actor: 'operator' });
const verdict = async (root: string, pluginId: string, pluginScope?: string) =>
  (await api.resolveAgentPluginActivation({ workspaceRoot: root, pluginId, pluginScope })).verdict;

describe('per-scope off record', () => {
  test('a scope turns a plugin off for that scope only and leaves activations.json alone', async () => {
    const root = await workspace();
    await off(root, 'app-a', 'notes');

    expect(await verdict(root, 'notes', 'app-a')).toBe('inactive');
    expect(await verdict(root, 'notes', 'app-b')).toBe('active');
    expect(await verdict(root, 'notes')).toBe('active');
    expect([...await api.readScopeDisabledPlugins({ workspaceRoot: root, pluginScope: 'app-a' })]).toEqual(['notes']);
    expect(await fs.readdir(root)).toEqual([SCOPE_ACTIVATIONS_FILENAME]);
  });

  test('turning a plugin on for a scope never turns on a plugin that is off for the workspace', async () => {
    const root = await workspace();
    await api.setAgentPluginActivation({ workspaceRoot: root, pluginId: 'notes', enabled: false, actor: 'operator' });
    const activations = await read(root, ACTIVATIONS_FILENAME);
    await off(root, 'app-a', 'notes');
    await on(root, 'app-a', 'notes');

    expect(await verdict(root, 'notes', 'app-a')).toBe('inactive');
    expect(await read(root, ACTIVATIONS_FILENAME)).toBe(activations);
    expect(JSON.parse(await read(root, SCOPE_ACTIVATIONS_FILENAME))).toEqual({ version: 1, scopes: {} });
  });

  test('prototype-named scopes and ids are ordinary data on write and read', async () => {
    const root = await workspace();
    expect(await verdict(root, 'constructor', '__proto__')).toBe('active');
    await off(root, '__proto__', 'constructor');
    await off(root, 'constructor', 'notes');

    expect(await verdict(root, 'constructor', '__proto__')).toBe('inactive');
    expect(await verdict(root, 'constructor', 'constructor')).toBe('active');
    expect(await verdict(root, 'notes', 'constructor')).toBe('inactive');
    await on(root, '__proto__', 'constructor');
    expect(await verdict(root, 'constructor', '__proto__')).toBe('active');
  });

  test('an unreadable record denies scoped checks and is never replaced', async () => {
    const root = await workspace();
    await fs.writeFile(path.join(root, SCOPE_ACTIVATIONS_FILENAME), '{ not json', 'utf8');

    expect(await verdict(root, 'notes', 'app-a')).toBe('undetermined');
    expect(await verdict(root, 'notes')).toBe('active');
    await expect(off(root, 'app-a', 'notes')).rejects.toBeInstanceOf(AgentPluginScopeActivationsUnreadableError);
    expect(await read(root, SCOPE_ACTIVATIONS_FILENAME)).toBe('{ not json');
  });

  test('an empty scope is refused', async () => {
    const root = await workspace();
    await expect(off(root, '', 'notes')).rejects.toThrow('a plugin scope must be a non-empty string');
    expect(await verdict(root, 'notes', '')).toBe('undetermined');
  });
});

describe('removing a plugin record clears its scope entries', () => {
  async function recorded(): Promise<string> {
    const root = await workspace();
    await api.setAgentPluginActivation({ workspaceRoot: root, pluginId: 'notes', enabled: false, actor: 'operator' });
    await off(root, 'app-a', 'notes');
    await off(root, 'app-a', 'other');
    return root;
  }

  test('an unreadable scope record refuses the removal before anything is written', async () => {
    const root = await recorded();
    const activations = await read(root, ACTIVATIONS_FILENAME);
    await fs.writeFile(path.join(root, SCOPE_ACTIVATIONS_FILENAME), '[]', 'utf8');

    await expect(api.deleteAgentPluginActivation({ workspaceRoot: root, pluginId: 'notes' }))
      .rejects.toBeInstanceOf(AgentPluginScopeActivationsUnreadableError);
    expect(await read(root, ACTIVATIONS_FILENAME)).toBe(activations);
  });

  /** Records rename targets and optionally fails the scope record's publication. */
  function recordingApi({ renamed, events, failScopeWrite }: { renamed: string[]; events: string[]; failScopeWrite: boolean }) {
    const wrapped: FilesystemPort = new Proxy(filesystem, { get(target, prop, receiver) {
      if (prop !== 'rename') return Reflect.get(target, prop, receiver) as unknown;
      return async (from: string, to: string) => {
        const name = path.basename(to);
        if (failScopeWrite && name === SCOPE_ACTIVATIONS_FILENAME) throw new Error('disk full');
        renamed.push(name);
        await target.rename(from, to);
      };
    } });
    return createAgentPluginActivations({ filesystem: wrapped, fileLock, clock, ids, process: processPort },
      { onEvent: ({ event }) => events.push(event) });
  }

  test('the activation record is written before the scope record', async () => {
    const root = await recorded();
    const renamed: string[] = [];
    await recordingApi({ renamed, events: [], failScopeWrite: false }).deleteAgentPluginActivation({ workspaceRoot: root, pluginId: 'notes' });

    expect(renamed).toEqual([ACTIVATIONS_FILENAME, SCOPE_ACTIVATIONS_FILENAME]);
    expect([...await api.readScopeDisabledPlugins({ workspaceRoot: root, pluginScope: 'app-a' })]).toEqual(['other']);
  });

  test('a failed scope write is reported, not thrown, and the entry stays off', async () => {
    const root = await recorded();
    const events: string[] = [];
    await recordingApi({ renamed: [], events, failScopeWrite: true }).deleteAgentPluginActivation({ workspaceRoot: root, pluginId: 'notes' });

    expect(events).toEqual(['scope-activation-cleanup-failed']);
    expect(Object.keys((await api.readAgentPluginActivations({ workspaceRoot: root })).plugins)).toEqual([]);
    expect(await verdict(root, 'notes', 'app-a')).toBe('inactive');
  });

  test('scope entries are cleared when the plugin has no activation record', async () => {
    const root = await workspace();
    await off(root, 'app-a', 'notes');
    await api.deleteAgentPluginActivation({ workspaceRoot: root, pluginId: 'notes' });

    expect(await verdict(root, 'notes', 'app-a')).toBe('active');
  });
});
