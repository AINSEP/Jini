import { describe, expect, it } from 'vitest';
import { findMediaModel, findProvider, modelsForSurface, AUDIO_MODELS_BY_KIND } from '../media-providers/providers.js';
import { VendorAdapterRegistry } from '../media-providers/dispatch/vendor-registry-core.js';

describe('public required/optional argument objects', () => {
  it('preserves catalog lookups and optional selection', () => {
    expect(findMediaModel({ id: 'gpt-image-2' })?.provider).toBe('openai');
    expect(findProvider({ id: 'missing' })).toBeNull();
    expect(modelsForSurface({ surface: 'audio' }, { audioKind: 'speech' })).toBe(AUDIO_MODELS_BY_KIND.speech);
  });

  it('keeps registry isolation with object methods', () => {
    const first = new VendorAdapterRegistry();
    const second = new VendorAdapterRegistry();
    expect(first.has({ providerId: 'example', routeKey: 'image' })).toBe(false);
    expect(second.list()).toEqual([]);
  });
});
