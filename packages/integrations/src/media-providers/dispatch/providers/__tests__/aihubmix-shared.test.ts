import { describe, expect, it } from 'vitest';
import {
  AIHUBMIX_APP_CODE,
  aihubmixAppCodeHeader,
  aihubmixGeminiImageUrl,
  aihubmixHeaders,
  aihubmixOriginFromBase,
  aihubmixWireModel,
  classifyAIHubMixModel,
} from '../aihubmix-shared.js';

describe('aihubmixHeaders / aihubmixAppCodeHeader', () => {
  it('builds the Bearer + APP-Code header set', () => {
    expect(aihubmixHeaders({ apiKey: 'sk-test' })).toEqual({ authorization: 'Bearer sk-test', 'APP-Code': AIHUBMIX_APP_CODE });
  });

  it('returns just the APP-Code header on its own', () => {
    expect(aihubmixAppCodeHeader()).toEqual({ 'APP-Code': AIHUBMIX_APP_CODE });
  });
});

describe('classifyAIHubMixModel', () => {
  it('classifies gemini-/imagen-prefixed models as gemini', () => {
    expect(classifyAIHubMixModel({ model: 'gemini-3-pro-image-preview' })).toBe('gemini');
    expect(classifyAIHubMixModel({ model: 'imagen-4' })).toBe('gemini');
  });

  it('normalizes case and surrounding whitespace before classifying', () => {
    expect(classifyAIHubMixModel({ model: ' GEMINI-Pro ' })).toBe('gemini');
  });

  it('excludes -nothink and -search suffixed gemini models from the gemini classification', () => {
    expect(classifyAIHubMixModel({ model: 'gemini-3-pro-nothink' })).toBe('openai');
    expect(classifyAIHubMixModel({ model: 'gemini-3-pro-search' })).toBe('openai');
  });

  it('excludes embedding models from the gemini classification', () => {
    expect(classifyAIHubMixModel({ model: 'gemini-embedding-001' })).toBe('openai');
  });

  it('classifies claude-prefixed models as anthropic', () => {
    expect(classifyAIHubMixModel({ model: 'claude-3-opus' })).toBe('anthropic');
  });

  it('falls back to openai for everything else, including an empty model id', () => {
    expect(classifyAIHubMixModel({ model: 'gpt-image-1' })).toBe('openai');
    expect(classifyAIHubMixModel({ model: '' })).toBe('openai');
  });
});

describe('aihubmixOriginFromBase', () => {
  it('returns the origin of a valid base URL', () => {
    expect(aihubmixOriginFromBase({ baseUrl: 'https://aihubmix.com/v1' })).toBe('https://aihubmix.com');
    expect(aihubmixOriginFromBase({ baseUrl: 'https://custom.gateway.example.com/v1/openai' })).toBe('https://custom.gateway.example.com');
  });

  it('defaults to the canonical AIHubMix origin when baseUrl is empty', () => {
    expect(aihubmixOriginFromBase({ baseUrl: '' })).toBe('https://aihubmix.com');
  });

  it('falls back to the canonical AIHubMix origin on an unparseable URL', () => {
    expect(aihubmixOriginFromBase({ baseUrl: 'not a url' })).toBe('https://aihubmix.com');
  });
});

describe('aihubmixGeminiImageUrl', () => {
  it('builds the Gemini-native generateContent endpoint with the model URI-encoded', () => {
    expect(aihubmixGeminiImageUrl({ baseUrl: 'https://aihubmix.com/v1', wireModel: 'gemini-3-pro-image-preview' })).toBe(
      'https://aihubmix.com/gemini/v1beta/models/gemini-3-pro-image-preview:generateContent',
    );
  });
});

describe('aihubmixWireModel', () => {
  it('maps known aihubmix- catalog ids to their real upstream names', () => {
    expect(aihubmixWireModel({ catalogId: 'aihubmix-gpt-image-1' })).toBe('gpt-image-1');
    expect(aihubmixWireModel({ catalogId: 'aihubmix-dall-e-3' })).toBe('dall-e-3');
    expect(aihubmixWireModel({ catalogId: 'aihubmix-tts-1' })).toBe('tts-1');
  });

  it('strips an unmapped aihubmix- prefix as a fallback', () => {
    expect(aihubmixWireModel({ catalogId: 'aihubmix-gemini-3-pro-image-preview' })).toBe('gemini-3-pro-image-preview');
  });

  it('passes an id with no aihubmix- prefix through unchanged', () => {
    expect(aihubmixWireModel({ catalogId: 'some-arbitrary-id' })).toBe('some-arbitrary-id');
  });
});
