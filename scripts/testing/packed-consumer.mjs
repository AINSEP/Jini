import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAllowedEndpointUrl } from '@jini-ai/ui/core';
import * as runtime from '@jini-ai/agent-runtime';
import { validateBaseUrl, runOpenAiToolTurn } from '@jini-ai/agent-runtime';
import { resolveProviderProtocol } from '@jini-ai/agent-runtime/providers/tool-turn';

const providerContract = JSON.parse(readFileSync(new URL('./provider-public-surface.json', import.meta.url), 'utf8'));
for (const name of providerContract.forbiddenSymbols) {
  assert.equal(Object.hasOwn(runtime, name), false, `Runtime exposes internal provider symbol: ${name}`);
}
for (const name of providerContract.requiredRuntime) {
  assert.ok(Object.hasOwn(runtime, name), `Runtime is missing public provider symbol: ${name}`);
}

// The settings policy and provider guard must agree when composed by an external host.
for (const { url, allowed } of [
  { url: 'https://api.example.test/v1', allowed: true },
  { url: 'http://127.0.0.1:1234', allowed: true },
  { url: 'http://10.0.0.1', allowed: false },
  { url: 'file:///tmp/config', allowed: false },
]) {
  assert.equal(isAllowedEndpointUrl({ raw: url }), allowed, `UI endpoint policy: ${url}`);
  assert.equal(validateBaseUrl({ baseUrl: url }).error === undefined, allowed, `Runtime endpoint policy: ${url}`);
}
assert.equal(resolveProviderProtocol({ provider: ' OpenAI ' }), 'openai');
assert.equal(resolveProviderProtocol({ provider: '__proto__' }), null);

/** Exercise the packed provider loop through its public entry with a host-owned transport. */
async function verifyToolTurn(_required) {
  const requests = [], events = [], calls = [];
  const tool = { id: 'canary-call', name: 'echo', input: { text: 'neutral' } };
  const result = await runOpenAiToolTurn({ apiKey: 'fixture-key', model: 'fixture-model',
    messages: [{ role: 'user', content: 'Echo neutral' }], onEvent: event => events.push(event) }, {
    baseUrl: 'http://127.0.0.1:1234',
    tools: [{ type: 'function', function: { name: 'echo', parameters: { type: 'object', properties: { text: { type: 'string' } } } } }],
    executeTool: async call => { calls.push(call); return { content: 'neutral' }; },
    fetchImpl: async ({ init }) => {
      requests.push(JSON.parse(init.body));
      const choice = requests.length === 1
        ? { delta: { tool_calls: [{ index: 0, id: tool.id, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] }, finish_reason: 'tool_calls' }
        : { delta: { content: 'neutral' }, finish_reason: 'stop' };
      return new Response(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
    },
  });
  assert.deepEqual(result, { finishReason: 'stop', toolTurns: 1 });
  assert.deepEqual(calls, [tool]);
  assert.equal(requests.length, 2);
  assert.ok(requests[1].messages.some(message => message.role === 'tool' && message.tool_call_id === tool.id && message.content === 'neutral'));
  assert.deepEqual(events.filter(event => event.type === 'error'), []);
  assert.deepEqual(events.filter(event => event.type === 'end'), [{ type: 'end', reason: 'stop' }]);
  assert.equal(events.filter(event => event.type === 'text_delta').map(event => event.delta).join(''), 'neutral');
}

await verifyToolTurn({});
console.log('PACKED_CONSUMER_FIXTURE_OK');
