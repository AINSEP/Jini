import { expect, it } from 'vitest';
import { createAgentPluginsController } from '../index.js';

const linked = {
  pluginId: 'assistant-face', enabled: true, providerPlugin: 'provider', version: null,
  description: null, keywords: [], skills: [], mcpServerIds: [],
};

it('reloads the provider-linked state after a refused activation and releases the refresh subscription', async () => {
  const refusal = Object.assign(new Error('Manage activation in Plugins'), { code: 'AGENT_PLUGIN_LINKED' });
  let decline!: (reason: Error) => void;
  const toggle = new Promise<void>((_resolve, reject) => { decline = reject; });
  const order: string[] = [];
  let notify: (() => void) | undefined;
  const controller = createAgentPluginsController({
    api: {
      install: async () => {},
      uninstall: async () => {},
      setEnabled: async () => { order.push('toggle'); await toggle; },
      list: async () => { order.push('list'); return [linked]; },
    },
    subscribeExternalRefresh(refresh) {
      notify = refresh;
      return () => { notify = undefined; };
    },
  });
  await controller.refresh();
  const pending = controller.setEnabled(linked.pluginId, false);
  notify!();
  expect(order).toEqual(['list', 'toggle']);
  expect(controller.getSnapshot().busy).toBe(true);
  decline(refusal);
  expect(await pending).toBe(false);
  expect(order).toEqual(['list', 'toggle', 'list']);
  expect(controller.getSnapshot()).toEqual({
    plugins: [linked], actionError: refusal, refreshError: null, busy: false, loading: false,
  });
  controller.dispose();
  expect(notify).toBeUndefined();
});

it('reports a committed install separately from a failed list reload', async () => {
  const refreshError = new Error('list unavailable');
  const installs: unknown[] = [];
  const controller = createAgentPluginsController({
    api: {
      install: async input => { installs.push(input); },
      uninstall: async () => {},
      setEnabled: async () => {},
      list: async () => { throw refreshError; },
    },
  });
  const source = { kind: 'zip-upload' as const, name: 'display.zip', bytes: new Uint8Array([1]) };
  expect(await controller.install(source)).toBe(true);
  expect(installs).toEqual([{ source }]);
  expect(controller.getSnapshot()).toEqual({
    plugins: null, actionError: null, refreshError, busy: false, loading: false,
  });
});
