import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { asPluginChannelService, definePluginServiceContribution, parseChannelServicesFile } from '@jini-ai/agent-plugins/lifecycle';

const providers = [
  { id: 'discord', credential: { botToken: 'one.two.three', channelIds: [] }, chatId: 'dm:123456789012345678', userId: '123456789012345679' },
  { id: 'slack', credential: { appToken: 'xapp-aaaaaaaaaaaaaaaa', botToken: 'xoxb-bbbbbbbbbbbbbbbb', channelIds: [] }, chatId: 'D0123', userId: 'U0123' },
  { id: 'signal', credential: { baseUrl: 'https://bridge.example', number: '+12025550100' }, chatId: '+12025550101', userId: '+12025550101' },
  { id: 'telegram', credential: '123456:abcdefghijklmnopqrstuv', chatId: '123456', userId: '123456' },
  { id: 'whatsapp', credential: { phoneNumberId: '123456', accessToken: 'a'.repeat(25), appSecret: 'b'.repeat(32), verifyToken: 'v'.repeat(32) }, chatId: '1234567', userId: '1234567' },
];

for (const { id, credential, chatId, userId } of providers) {
  test(`the ${id} service binds the scoped approval before a delivery`, async () => {
    const root = new URL(`../${id}/`, import.meta.url);
    const scope = { workspaceId: 'workspace' };
    const filename = 'jini-channel-services.json';
    const definition = definePluginServiceContribution({
      kind: 'channel', scope, filename, parse: parseChannelServicesFile, validate: asPluginChannelService,
    });
    const parsed = definition.parse({ raw: await readFile(new URL(filename, root), 'utf8') });
    assert.equal(parsed.ok, true);
    const [descriptor] = parsed.descriptors;
    const entry = await definition.load({
      plugin: { pluginId: id, packageRoot: root.pathname }, descriptor,
      importModule: async ({ modulePath }) => ({ exported: (await import(new URL(modulePath, root).href)).default }),
    });
    assert.equal(entry.definition.id, id);
    const calls = [];
    const adapter = await entry.definition.provider.bind({
      readCredential: async (target) => {
        assert.deepEqual(target, { scope });
        return typeof credential === 'string' ? credential : JSON.stringify(credential);
      },
      approveDelivery: async (proposal) => {
        calls.push(proposal);
        return false;
      },
    }, { fetch: async () => assert.fail('an unapproved delivery reached the provider') });
    const input = { peer: { chatId, userId }, text: 'Example reply' };
    const signal = new AbortController().signal;
    assert.deepEqual(await adapter.deliver(input, signal), { kind: 'permanent-failure' });
    assert.deepEqual(calls, [{ scope, input, signal }]);
    adapter.close?.();
  });
}
