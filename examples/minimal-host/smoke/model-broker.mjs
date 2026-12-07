// Run from a host with the candidate tarball installed. The in-memory ledger is only a test double.
import assert from 'node:assert/strict';
import { createModelBroker, providerWire } from '@jini-ai/agent-runtime/providers/model-broker';

const binding = {
  grantId: 'example-grant', scope: 'fixture:workspace', providerId: 'example', protocol: 'google',
  origin: 'https://models.example.test', model: 'bound', maxOutputTokens: 8, expiresAt: Date.now() + 60_000,
  pricing: { inputUsdPerMTok: '1', outputUsdPerMTok: '2' },
};
const suffix = providerWire.google.nativeSuffix.replace('{model}', binding.model);
const byIdentity = new Map();
const trace = 'data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":3}}\n\n';
const broker = createModelBroker({
  authorize: async ({ request }) => request.headers.get('x-host-session') === 'fixture-session' ? binding : null,
  resolveKey: async ({ binding: authorized }) => authorized.scope === binding.scope ? 'fixture-upstream-key' : null,
  ledger: {
    async append({ row }) {
      const identity = JSON.stringify([row.scope, row.requestId, row.kind]);
      if (byIdentity.has(identity)) return 'duplicate';
      byIdentity.set(identity, row);
      return 'appended';
    },
  },
}, {
  lookup: async () => [{ address: '8.8.8.8', family: 4 }],
  async transport({ url, init }) {
    assert.equal(url, binding.origin + suffix + '?alt=sse');
    assert.equal(init.headers['x-goog-api-key'], 'fixture-upstream-key');
    assert.equal(init.headers['x-host-session'], undefined);
    assert.deepEqual([...byIdentity.values()].map(row => row.kind), ['intent']);
    return {
      ok: true, status: 200, contentType: 'text/event-stream',
      body: (async function* () { yield new TextEncoder().encode(trace); })(),
    };
  },
});

const response = await broker.handle({
  request: new Request('https://host.example.test/models/example' + suffix + '?alt=sse', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-host-session': 'fixture-session' },
    body: JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 8 } }),
  }),
  route: { providerId: 'example', suffix },
});
assert.equal(response.status, 200);
assert.equal(await response.text(), trace);
assert.deepEqual([...byIdentity.values()].map(row => [row.kind, row.costUsdMicros]), [['intent', undefined], ['completion', '8']]);
