import { expect, it } from 'vitest';
import { createModelBroker } from '../model-broker.js';
import type { ModelPricing } from '../model-broker.js';
import { call, chatDone, chatFinish, event, fixture, nativeResponse, splitBytes } from './model-broker-fixture.js';

const rows = [
  { input: 1, output: 1, pricing: { inputUsdPerMTok: '0.5', outputUsdPerMTok: '0.5' }, cost: '1' },
  { input: 1, output: 0, pricing: { inputUsdPerMTok: '0.5' }, cost: '0' },
  { input: 3, output: 0, pricing: { inputUsdPerMTok: '0.5' }, cost: '2' },
  { input: 5, output: 0, pricing: { inputUsdPerMTok: '0.5' }, cost: '2' },
  { input: 5, output: 1, pricing: { inputUsdPerMTok: '0.5' }, cost: null },
  { input: 5, output: undefined, pricing: { inputUsdPerMTok: '0.5' }, cost: null },
  { input: 1, output: 0, pricing: { inputUsdPerMTok: '0.50000000000001' }, cost: '1' },
] satisfies Array<{ input: number; output: number | undefined; pricing: ModelPricing; cost: string | null }>;

it.each(rows)('rounds total once or keeps unknown counts/rates unknown (%#)', async ({ input, output, pricing, cost }) => {
  const trace = chatFinish + event({ choices: [], usage: { prompt_tokens: input, completion_tokens: output, total_tokens: 17 } }) + chatDone;
  const f = fixture({ binding: { pricing }, upstream: async () => nativeResponse(splitBytes(trace)) });
  await (await createModelBroker(f.ports, f.limits).handle(call())).text();
  expect(f.rows[1]).toMatchObject({ kind: 'completion', costUsdMicros: cost, usage: { totalTokens: 17 } });
});

it('keeps the intent rate snapshot despite a later host pricing refresh', async () => {
  const f = fixture();
  const append = f.ports.ledger.append;
  f.ports.ledger.append = async input => {
    const outcome = await append(input);
    if (input.row.kind === 'intent') f.binding.pricing = { inputUsdPerMTok: '1000' };
    return outcome;
  };
  await (await createModelBroker(f.ports, f.limits).handle(call())).text();
  expect(f.rows[0]).toMatchObject({ pricing: { inputUsdPerMTok: '2' } });
  expect(f.rows[1]).toMatchObject({ kind: 'completion', costUsdMicros: '29' });
});

it('replaces cumulative usage snapshots and does not price an unclassified cache write', async () => {
  const frames = [
    event({ type: 'message_start', message: { usage: { input_tokens: 1, cache_creation_input_tokens: 2 } } }),
    event({ type: 'message_delta', usage: { output_tokens: 2 } }),
    event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } }),
    event({ type: 'message_stop' }),
  ].join('');
  const f = fixture({ binding: { protocol: 'anthropic' }, upstream: async () => nativeResponse(splitBytes(frames)) });
  const body = { model: 'bound-model', max_tokens: 20, stream: true, messages: [{ role: 'user', content: 'hi' }] };
  const response = await createModelBroker(f.ports, f.limits).handle(call(body, { suffix: '/v1/messages' }));
  expect(await response.text()).toBe(frames);
  expect(f.rows[1]).toMatchObject({
    kind: 'completion', costUsdMicros: null, usage: { inputTokens: 3, outputTokens: 4, unpriceable: true },
  });
});
