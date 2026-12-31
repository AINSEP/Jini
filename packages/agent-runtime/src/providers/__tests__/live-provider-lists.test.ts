import { expect, it } from 'vitest';
import { listProviderModels, type ProviderModelsInput } from '../model-catalog.js';

const noDns = async () => [{ address: '8.8.8.8', family: 4 }];

it('uses the regional Bedrock list exclusively, including an empty list, with labelled offline fallback', async () => {
  const input = { protocol: 'bedrock', baseUrl: 'https://bedrock.us-east-1.amazonaws.com', apiKey: '' } as const;
  const query = (listFoundationModels: NonNullable<ProviderModelsInput['listFoundationModels']>) =>
    listProviderModels(input, { dnsLookup: noDns, listFoundationModels });
  const result = await query(async () => ({ modelSummaries: [
    { modelId: 'fresh', modelName: 'Fresh' }, { modelId: 'audio', outputModalities: ['AUDIO'] },
  ] }));
  expect(result).toMatchObject({ source: 'provider-api', models: [{ id: 'fresh', label: 'Fresh' }] });
  expect(await query(async () => ({ modelSummaries: [] }))).toMatchObject({ kind: 'no_models', models: [] });
  expect(await query(async () => { throw new Error('offline'); })).toMatchObject({ source: 'offline-fallback' });
});

it('requests the selected live media catalogue and separates chat rows', async () => {
  const urls: string[] = [];
  const result = await listProviderModels({ protocol: 'aihubmix', baseUrl: 'https://aihubmix.com/v1', apiKey: '' }, {
    aihubmixType: 'image_generation', dnsLookup: noDns,
    fetchFn: async url => {
      urls.push(String(url));
      return Response.json({ data: [
        { model_id: 'picture', model_name: 'Picture', types: 'image_generation,llm' },
        { model_id: 'chat', types: 'llm' },
      ] });
    },
  });
  expect(urls).toEqual(['https://aihubmix.com/api/v1/models?type=image_generation']);
  expect(result.models).toEqual([{ id: 'picture', label: 'Picture' }]);
});
