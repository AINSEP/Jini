import { describe, expect, it } from 'vitest';
import { MediaPolicyToken, MediaTaskStoreToken } from '../tokens.js';

describe('@jini-ai/integrations/media-providers tokens', () => {
  it('are one-cardinality tokens with the jini.media.* namespace and version 1', () => {
    for (const t of [MediaTaskStoreToken, MediaPolicyToken]) {
      expect(t.cardinality).toBe('one');
      expect(t.version).toBe(1);
      expect(t.id.startsWith('jini.media.')).toBe(true);
    }
  });

  it('have distinct ids', () => {
    const ids = new Set([MediaTaskStoreToken.id, MediaPolicyToken.id]);
    expect(ids.size).toBe(2);
  });
});
