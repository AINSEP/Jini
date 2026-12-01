import { describe, expect, it } from 'vitest';
import {
  AIHUBMIX_APP_CODE,
  aihubmixAppCodeHeader,
  aihubmixCatalogUrl,
  aihubmixHeaders,
  aihubmixOriginFromBase,
  parseAIHubMixCatalog,
} from '../aihubmix.js';

describe('aihubmixHeaders / aihubmixAppCodeHeader', () => {
  it('includes bearer auth and the APP-Code header', () => {
    expect(aihubmixHeaders({ apiKey: 'key1' })).toEqual({
      authorization: 'Bearer key1',
      'APP-Code': AIHUBMIX_APP_CODE,
    });
  });

  it('aihubmixAppCodeHeader returns just the attribution header', () => {
    expect(aihubmixAppCodeHeader()).toEqual({ 'APP-Code': AIHUBMIX_APP_CODE });
  });
});

describe('aihubmixOriginFromBase', () => {
  it('returns the origin of a valid base url', () => {
    expect(aihubmixOriginFromBase({ baseUrl: 'https://aihubmix.com/v1' })).toBe('https://aihubmix.com');
  });

  it('falls back to the default base url origin when empty', () => {
    expect(aihubmixOriginFromBase({ baseUrl: '' })).toBe('https://aihubmix.com');
  });

  it('falls back to the hardcoded origin on an invalid url', () => {
    expect(aihubmixOriginFromBase({ baseUrl: 'not a url' })).toBe('https://aihubmix.com');
  });
});

describe('aihubmixCatalogUrl', () => {
  it('builds the catalogue url from a valid base url origin', () => {
    expect(aihubmixCatalogUrl({ baseUrl: 'https://aihubmix.com/v1', type: 'llm' })).toBe(
      'https://aihubmix.com/api/v1/models?type=llm',
    );
  });

  it('falls back to the default origin when base url is empty or invalid', () => {
    expect(aihubmixCatalogUrl({ baseUrl: '', type: 'image_generation' })).toBe(
      'https://aihubmix.com/api/v1/models?type=image_generation',
    );
    expect(aihubmixCatalogUrl({ baseUrl: 'not a url', type: 'tts' })).toBe('https://aihubmix.com/api/v1/models?type=tts');
  });
});

describe('parseAIHubMixCatalog', () => {
  it('returns an empty array when data.data is not an array', () => {
    expect(parseAIHubMixCatalog({ data: {} })).toEqual([]);
    expect(parseAIHubMixCatalog({ data: null })).toEqual([]);
  });

  it('parses model_id/model_name rows, de-duplicating by id', () => {
    const data = {
      data: [
        { model_id: 'gpt-4o', model_name: 'GPT-4o' },
        { model_id: 'gpt-4o', model_name: 'dup' },
        { model_id: '', model_name: 'skip-empty-id' },
        { model_id: 'no-name' },
        { model_name: 'no model_id field at all' },
      ],
    };
    expect(parseAIHubMixCatalog({ data: data })).toEqual([
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'no-name', label: 'no-name' },
    ]);
  });

  it('drops media-generation rows from the chat catalog', () => {
    const data = {
      data: [
        { model_id: 'gpt-4o', model_name: 'GPT-4o', types: 'llm' },
        { model_id: 'gpt-image-2', model_name: 'GPT Image 2', types: 'image_generation,llm' },
        { model_id: 'no-types-row', model_name: 'Kept (no metadata)' },
      ],
    };
    expect(parseAIHubMixCatalog({ data: data })).toEqual([
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'no-types-row', label: 'Kept (no metadata)' },
    ]);
  });

  it('tolerates a non-string types field', () => {
    const data = { data: [{ model_id: 'a', model_name: 'A', types: 42 }] };
    expect(parseAIHubMixCatalog({ data: data })).toEqual([{ id: 'a', label: 'A' }]);
  });
});
