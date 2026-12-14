import { expect, it } from 'vitest';
import { anthropicUsage, estimateMicros, googleUsage } from '../model-broker-usage.js';

const pricing = { inputUsdPerMTok: '2', outputUsdPerMTok: '3' };

const googleBase = {
  promptTokenCount: 2,
  candidatesTokenCount: 2,
  thoughtsTokenCount: 1,
  toolUsePromptTokenCount: 0,
  serviceTier: 'STANDARD',
  promptTokensDetails: [{ modality: 'TEXT' }],
  cacheTokensDetails: [{ modality: 'TEXT' }],
  candidatesTokensDetails: [{ modality: 'TEXT' }],
};

const googleRows = [
  { name: 'prices STANDARD TEXT-only usage', usage: googleBase, unpriceable: false, cost: '13' },
  { name: 'rejects tool use prompt tokens', usage: { ...googleBase, toolUsePromptTokenCount: 3 }, unpriceable: true, cost: null },
  { name: 'rejects an unsupported service tier', usage: { ...googleBase, serviceTier: 'FLEX' }, unpriceable: true, cost: null },
  {
    name: 'rejects mixed TEXT then IMAGE prompt details',
    usage: { ...googleBase, promptTokensDetails: [{ modality: 'TEXT' }, { modality: 'IMAGE' }] },
    unpriceable: true,
    cost: null,
  },
  { name: 'rejects a nonarray candidates details value', usage: { ...googleBase, candidatesTokensDetails: { modality: 'TEXT' } }, unpriceable: true, cost: null },
  { name: 'rejects nontext cache details', usage: { ...googleBase, cacheTokensDetails: [{ modality: 'IMAGE' }] }, unpriceable: true, cost: null },
];

it.each(googleRows)('google $name', ({ usage, unpriceable, cost }) => {
  const evidence = googleUsage(usage);
  expect(evidence).toMatchObject({ inputTokens: 2, outputTokens: 3 });
  expect(evidence.unpriceable).toBe(unpriceable);
  expect(estimateMicros({ usage: evidence, pricing })).toBe(cost);
});

const anthropicBase = {
  input_tokens: 2,
  output_tokens: 3,
  service_tier: 'standard',
  inference_geo: 'global',
  iterations: [],
  server_tool_use: { web_search_requests: 0 },
};

const anthropicRows = [
  { name: 'prices standard global usage', usage: anthropicBase, unpriceable: false, cost: '13' },
  { name: 'rejects a nonstandard service tier', usage: { ...anthropicBase, service_tier: 'priority' }, unpriceable: true, cost: null },
  { name: 'rejects a nonglobal inference geography', usage: { ...anthropicBase, inference_geo: 'us' }, unpriceable: true, cost: null },
  { name: 'rejects non-empty iterations', usage: { ...anthropicBase, iterations: [{ reason: 'retry' }] }, unpriceable: true, cost: null },
  { name: 'rejects malformed iterations', usage: { ...anthropicBase, iterations: 'none' }, unpriceable: true, cost: null },
  {
    name: 'rejects a nonzero second server tool counter',
    usage: { ...anthropicBase, server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } },
    unpriceable: true,
    cost: null,
  },
  { name: 'rejects a malformed server tool counter', usage: { ...anthropicBase, server_tool_use: { web_search_requests: -1 } }, unpriceable: true, cost: null },
];

it.each(anthropicRows)('anthropic $name', ({ usage, unpriceable, cost }) => {
  const evidence = anthropicUsage(usage);
  expect(evidence).toMatchObject({ inputTokens: 2, outputTokens: 3 });
  expect(evidence.unpriceable).toBe(unpriceable);
  expect(estimateMicros({ usage: evidence, pricing })).toBe(cost);
});
