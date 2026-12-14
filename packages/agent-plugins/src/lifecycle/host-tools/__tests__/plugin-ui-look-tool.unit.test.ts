import { expect, test, vi } from 'vitest';
import { ToolInputError, type ToolExecutionContext } from '@jini-ai/core';
import { PLUGIN_UI_SET_LOOK, pluginUiLookHandler, pluginUiLookRisk, pluginUiLookToolCatalog, type PluginLookPort, type SetPluginUiLook } from '../index.js';

const call = (input: unknown, signal = new AbortController().signal): ToolExecutionContext => ({
  input, executionId: 'look-call', run: { id: 'restyle' }, principal: { id: 'owner' }, signal,
});

test('the catalog entry carries the host permission, the durable side effect and the look enum', () => {
  const [entry] = pluginUiLookToolCatalog({ permission: 'plugin-ui:style' });
  expect(entry).toMatchObject({
    name: PLUGIN_UI_SET_LOOK,
    sideEffects: 'mutates-durable-state',
    authorization: { permission: 'plugin-ui:style' },
    inputSchema: { required: ['pluginId', 'look'], properties: { look: { enum: ['own', 'match-host', 'own+overrides', 'custom'] } } },
  });
  expect(pluginUiLookRisk.get(PLUGIN_UI_SET_LOOK)).toBe('mutates-durable-state');
});

test('passes a valid request to the host with the caller and signal', async () => {
  const setLook = vi.fn<SetPluginUiLook>();
  const signal = new AbortController().signal;
  await expect(pluginUiLookHandler({ setLook })(call({ pluginId: 'calendar', look: 'match-host' }, signal)))
    .resolves.toEqual({ changed: true, pluginId: 'calendar', look: 'match-host' });
  expect(setLook).toHaveBeenCalledWith({ pluginId: 'calendar', look: 'match-host' }, { principalId: 'owner', signal });
});

test.each([
  [{ pluginId: 'calendar', look: 'loud' }, 'look must be one of own, match-host, own+overrides, custom.'],
  [{ pluginId: 'calendar' }, 'look must be one of own, match-host, own+overrides, custom.'],
  [{ pluginId: 'bad"id', look: 'own' }, 'Plugin id "bad\\"id" cannot name a plugin UI root'],
  [{ look: 'own' }, 'Plugin id undefined cannot name a plugin UI root'],
  [{ pluginId: 'calendar', look: 'own', theme: 'dark' }, 'Unexpected plugin_ui_set_look field "theme": send only pluginId and look.'],
])('refuses %j before calling the host', async (input, message) => {
  const setLook = vi.fn<SetPluginUiLook>();
  const result = pluginUiLookHandler({ setLook })(call(input));
  await expect(result).rejects.toThrow(ToolInputError);
  await expect(result).rejects.toThrow(message);
  expect(setLook).not.toHaveBeenCalled();
});

test('does nothing once the call is abandoned', async () => {
  const setLook = vi.fn<SetPluginUiLook>();
  const controller = new AbortController();
  controller.abort();
  await expect(pluginUiLookHandler({ setLook })(call({ pluginId: 'calendar', look: 'custom' }, controller.signal)))
    .resolves.toEqual({ changed: false, reason: 'abandoned' });
  expect(setLook).not.toHaveBeenCalled();
});

test('lets host failures through unchanged', async () => {
  const failure = new Error('Plugin calendar is not installed');
  const setLook = vi.fn<SetPluginUiLook>(() => { throw failure; });
  await expect(pluginUiLookHandler({ setLook })(call({ pluginId: 'calendar', look: 'own' }))).rejects.toBe(failure);
});

test('awaits a host look port instead of a setLook callback', async () => {
  const set = vi.fn<PluginLookPort['set']>();
  const port: PluginLookPort = { get: () => undefined, set };
  const signal = new AbortController().signal;
  await expect(pluginUiLookHandler({ port })(call({ pluginId: 'calendar', look: 'custom' }, signal)))
    .resolves.toEqual({ changed: true, pluginId: 'calendar', look: 'custom' });
  expect(set).toHaveBeenCalledWith({ pluginId: 'calendar', look: 'custom' }, { principalId: 'owner', signal });
});

test('propagates port failures unchanged and leaves an abandoned call untouched', async () => {
  const failure = new Error('look store offline');
  const set = vi.fn<PluginLookPort['set']>(() => { throw failure; });
  const port: PluginLookPort = { get: () => undefined, set };
  await expect(pluginUiLookHandler({ port })(call({ pluginId: 'calendar', look: 'own' }))).rejects.toBe(failure);
  const controller = new AbortController();
  controller.abort();
  await expect(pluginUiLookHandler({ port })(call({ pluginId: 'calendar', look: 'own' }, controller.signal)))
    .resolves.toEqual({ changed: false, reason: 'abandoned' });
  expect(set).toHaveBeenCalledTimes(1);
});

test('refuses a handler with both or neither look source', () => {
  const port: PluginLookPort = { get: () => undefined, set: () => undefined };
  expect(() => pluginUiLookHandler({} as never)).toThrow('pluginUiLookHandler needs setLook or port.');
  expect(() => pluginUiLookHandler({ setLook: () => undefined, port } as never)).toThrow('pluginUiLookHandler takes setLook or port, not both.');
});
