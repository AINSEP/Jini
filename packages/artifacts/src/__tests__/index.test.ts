import { describe, expect, it } from 'vitest';
import * as artifacts from '../index.js';

describe('artifacts barrel', () => {
  it('re-exports the public surface of every artifacts module', () => {
    expect(typeof artifacts.validateArtifactManifestInput).toBe('function');
    expect(typeof artifacts.createInMemoryArtifactStore).toBe('function');
  });

  it('does NOT export the retired disk-backed stub guard', () => {
    // Retirement must not reintroduce disk-scanning values at the universal root.
    expect((artifacts as Record<string, unknown>).findPriorArtifactSiblings).toBeUndefined();
    expect((artifacts as Record<string, unknown>).evaluateArtifactStubGuard).toBeUndefined();
  });
});
