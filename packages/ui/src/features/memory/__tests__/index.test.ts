// Smoke test for this feature's own public barrel — every other test in this
// suite imports concrete modules or private transport fixtures directly, so nothing else ever actually loads `index.ts` itself.
// Mirrors the package-level `src/index.test.ts`'s completeness check, scoped
// to this one feature's barrel.
import { describe, expect, it } from 'vitest';
import * as barrel from '../index.js';

describe('features/memory barrel (index.ts)', () => {
  it('re-exports the retained rules, constants, and formatters', () => {
    expect(typeof barrel.enabledPatch).toBe('function');
    expect(typeof barrel.singleFlagPatch).toBe('function');
    expect(typeof barrel.visibleExtractionsFor).toBe('function');
    expect(typeof barrel.upsertMemoryConnector).toBe('function');
    expect(typeof barrel.applyMemoryConnectorStatus).toBe('function');
    expect(typeof barrel.connectorWithPendingAuthorization).toBe('function');
    expect(typeof barrel.memoryEntryIdForConnectorSuggestion).toBe('function');
    expect(Array.isArray(barrel.TYPES)).toBe(true);
    expect(Array.isArray(barrel.STARTERS)).toBe(true);
    expect(typeof barrel.describeRecord).toBe('function');
    expect(typeof barrel.createAsyncCommitGuard).toBe('function');
  });

  it('re-exports every dumb component', () => {
    expect(typeof barrel.MemoryHooksPanel).toBe('function');
    expect(typeof barrel.MemoryHowPanel).toBe('function');
    expect(typeof barrel.MemoryEntryCard).toBe('function');
    expect(typeof barrel.MemoryExtractionCard).toBe('function');
    expect(typeof barrel.MemoryList).toBe('function');
  });
});
