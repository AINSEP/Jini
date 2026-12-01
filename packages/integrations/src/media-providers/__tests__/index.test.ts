import { describe, expect, it } from 'vitest';
import * as barrel from '../index.js';

describe('@jini-ai/integrations/media-providers barrel completeness', () => {
  it('re-exports the provider catalogue', () => {
    expect(barrel.MEDIA_PROVIDERS.length).toBeGreaterThan(0);
    expect(barrel.findMediaModel).toBeTypeOf('function');
    expect(barrel.findProvider).toBeTypeOf('function');
    expect(barrel.modelsForSurface).toBeTypeOf('function');
  });

  it('re-exports the dispatch engine', () => {
    expect(barrel.createMediaDispatchEngine).toBeTypeOf('function');
    expect(barrel.resolveProviderCredentialsFromEnv).toBeTypeOf('function');
    expect(barrel.renderStub).toBeTypeOf('function');
    expect(barrel.buildRenderContext).toBeTypeOf('function');
  });
});
