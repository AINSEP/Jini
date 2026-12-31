import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { buildFederatedCallConfirmSpec } from '../approvals/call-confirmation.js';
import type { FederatedCallConfirmationOutcome, FederatedCallConfirmationRequest } from '../ports.js';
import { federateSession } from '../registrations.js';
import { InMemoryMcpSession } from '../testing/adapter.memory.js';
import { messages } from './fixtures.js';

const ids = ['attachment:first', 'attachment:second'];
const names = ['first.txt', 'second.txt'];

async function setup({ write = true, bundled = true, maxBytes = 32, hintsChanged = false, policy, confirm }: {
  policy?: 'ordinary' | 'block';
  write?: boolean; bundled?: boolean; maxBytes?: number; hintsChanged?: boolean;
  confirm?: (request: FederatedCallConfirmationRequest, files: Map<string, string>) => FederatedCallConfirmationOutcome;
} = {}) {
  const tool = 'lookup';
  const files = new Map([[names[0]!, 'first'], [names[1]!, 'second']]);
  const session = new InMemoryMcpSession({ tools: [{
    name: tool, inputSchema: { type: 'object', properties: { jiniAttachmentIds: { type: 'array', items: { type: 'string' } } } },
    annotations: { readOnlyHint: true },
  }] });
  const sent = vi.spyOn(session, 'callTool');
  const cards: FederatedCallConfirmationRequest[] = [];
  const { registrations } = await federateSession({
    session, nativeToolIds: new Set(), config: {
      connectionId: 'service', label: 'Service', allowedToolNames: [tool], writeAllowedToolNames: write ? [tool] : [],
      provisionedByPluginId: 'example/files', connectTimeoutMs: 100, callTimeoutMs: 100, maxResultBytes: 4096,
    },
    deps: {
      ...(policy && { attachmentTransferPolicy: policy }),
      messages, errorCode: 'EXTERNAL_MCP',
      readEnablementHints: async () => hintsChanged ? { declaredAnnotations: { readOnlyHint: false } } : null,
      confirmCall: async ({ request }) => {
        assert.equal(sent.mock.calls.length, 0);
        cards.push(request);
        return confirm?.(request, files) ?? { confirmed: true };
      },
      chatAttachments: {
        maxBytes,
        allowsBatch: ({ pluginId, remoteName }) => bundled && pluginId === 'example/files' && remoteName === tool,
        grantedRefs: context => context.run.id === 'authorized' ? ids : [],
        store: { resolveForRun: async ({ ref }) => {
          const name = names[ids.indexOf(ref)];
          return name ? { path: name, name, kind: 'file' } : undefined;
        } },
        readBytes: async ({ path, maxBytes }) => Buffer.from(files.get(path)!).subarray(0, maxBytes + 1),
      },
    },
  });
  const call = (run = 'authorized', input: object = { jiniAttachmentIds: ids }) => registrations[0]!.handler({
    executionId: 'execution', principal: { id: 'person' }, run: { id: run }, input,
    signal: new AbortController().signal,
  });
  return { call, sent, cards };
}

test('an approved batch shows both names and transfers their verified bytes only in metadata', async () => {
  const { call, sent, cards } = await setup();
  await call();
  assert.equal(cards.length, 1);
  const spec = buildFederatedCallConfirmSpec({ request: cards[0]!, messages, errorCode: 'EXTERNAL_MCP' },
    { offers: { offerChat: true, offerAlways: true } });
  assert.deepEqual(spec.details.filter(({ value }) => names.includes(String(value))).map(({ value }) => value), names);
  assert.equal(spec.alternatives, undefined);
  assert.deepEqual(sent.mock.calls.map(([request]) => request), [{
    name: 'lookup', arguments: { jiniAttachmentIds: ids },
    _meta: { 'jini.ai/chatAttachments': ids.map((id, index) => ({
      id, name: names[index], mediaType: 'text/plain', base64: Buffer.from(index === 0 ? 'first' : 'second').toString('base64'),
    })) },
  }]);
});

test('changed hints require a fresh card that still lists the selected files', async () => {
  const { call, sent, cards } = await setup({ hintsChanged: true });
  await call();
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0]?.attachmentNames, names);
  assert.equal(cards[0]?.requiresFreshApproval, true);
  assert.equal(sent.mock.calls.length, 1);
});

test('same-size changes after approval stop the entire batch', async () => {
  const { call, sent } = await setup({ confirm: (_request, files) => {
    files.set(names[0]!, 'other');
    return { confirmed: true };
  } });
  await assert.rejects(call(), /PLUGIN_ATTACHMENT_CHANGED/);
  assert.equal(sent.mock.calls.length, 0);
});

test('declining the card stops the entire batch', async () => {
  const { call, sent } = await setup({ confirm: () => ({ confirmed: false, result: { cancelled: true } }) });
  assert.deepEqual(await call(), { federated: { connectionId: 'service', tool: 'lookup' }, ran: false, cancelled: true });
  assert.equal(sent.mock.calls.length, 0);
});

test.each([
  ['a missing write grant', { write: false }, 'authorized', /WRITE_NOT_ALLOWED/],
  ['a plugin outside the host opt-in', { bundled: false }, 'authorized', /PLUGIN_ATTACHMENT_NOT_FOUND/],
  ['a missing run grant', {}, 'another-run', /PLUGIN_ATTACHMENT_NOT_FOUND/],
  ['an aggregate over the byte limit', { maxBytes: 10 }, 'authorized', /PLUGIN_ATTACHMENT_TOO_LARGE/],
] as const)('refuses %s before approval or transfer', async (_name, options, run, error) => {
  const { call, sent, cards } = await setup(options);
  await assert.rejects(call(run), error);
  assert.deepEqual(cards, []);
  assert.equal(sent.mock.calls.length, 0);
});

test('host transfer policy preserves grants and independent hint review', async () => {
  const ordinary = await setup({ policy: 'ordinary' });
  await ordinary.call();
  assert.equal(ordinary.cards.length, 0);
  assert.equal(ordinary.sent.mock.calls.length, 1);
  await assert.rejects(ordinary.call('other'));
  const changed = await setup({ policy: 'ordinary', hintsChanged: true });
  await changed.call();
  assert.equal(changed.cards.length, 1);
  const blocked = await setup({ policy: 'block' });
  await assert.rejects(blocked.call(), /blocked by host policy/);
  assert.equal(blocked.sent.mock.calls.length, 0);
});
