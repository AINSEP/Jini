import { describe, expect, it } from 'vitest';

import {
  parseRegistrySpecifier,
  resolveRegistryEntryVersion,
} from '../versioning.js';

describe('registry versioning', () => {
  it('parses a specifier and resolves its version', () => {
    expect(parseRegistrySpecifier({ input: 'vendor/name' })).toEqual({ name: 'vendor/name' });
    expect(
      resolveRegistryEntryVersion({ entry: { name: 'vendor/name', version: '1.0.0', source: 's' } }),
    ).toMatchObject({ version: '1.0.0', source: 's' });
  });
});
