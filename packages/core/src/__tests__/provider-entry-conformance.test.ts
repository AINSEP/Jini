import { expect, test, vi } from 'vitest';
import { providerOk } from '../provider-registry.js';
import { defineProviderEntry } from '../provider-entry.js';
import { runProviderEntryConformance } from '../provider-entry/testkit.js';

const makeEntry = () => ({
  id: 'sample',
  provider: defineProviderEntry({
    contract: 'sample', port: { kind: 'operation', methods: ['read'] }, version: 1, credentialKeys: [], capabilities: ['read', 'write'],
    supports: request => request === 'read' || request === 'write',
    load: async () => ({ read: async () => providerOk({ value: 42 }) }),
  }),
});
runProviderEntryConformance(test, { makeEntry, sampleRequest: capability => capability });

test('kit catches bad ids, fresh loads, ignored signals and overstated capabilities and disposes each fixture', async () => {
  const cases: (() => Promise<void>)[] = [];
  const dispose = vi.fn(async () => {});
  runProviderEntryConformance((_, run) => cases.push(run), {
    makeEntry: () => ({
      id: 'bad-id',
      provider: { ...makeEntry().provider, dispose, load: async () => ({ read: async () => providerOk({ value: 42 }) }) },
    }),
    sampleRequest: capability => capability === 'write' ? 'unsupported' : capability,
  });
  expect(cases).toHaveLength(5);
  await expect(cases[0]!()).rejects.toThrow('Invalid provider id');
  await expect(cases[1]!()).rejects.toThrow('one shared load promise');
  await expect(cases[2]!()).rejects.toThrow('Aborted load succeeded');
  await expect(cases[3]!()).resolves.toBeUndefined();
  await expect(cases[4]!()).rejects.toThrow('Unsupported advertised capability: write');
  expect(dispose).toHaveBeenCalledTimes(5);
});
