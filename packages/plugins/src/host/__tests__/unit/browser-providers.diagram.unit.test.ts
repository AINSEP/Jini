import { expect, it } from 'vitest';
import { supportsBrowserProviderContract, validBrowserProviderId, validateBrowserProviders } from '../../browser-providers.js';

const integrity = { 'client/provider.js': `sha256-${'a'.repeat(64)}` };
const diagram = { id: 'plugin.dagre', kind: 'diagram', contractVersion: 1, kinds: ['graph', 'er'], javascript: 'client/provider.js' };

it('admits a diagram browser provider next to the chart contract', () => {
  expect(validateBrowserProviders({ browserProviders: [diagram], integrity })).toEqual([]);
});

it('names the diagram contract when its version is wrong', () => {
  expect(validateBrowserProviders({ browserProviders: [{ ...diagram, contractVersion: 2 }], integrity }))
    .toEqual([{ code: 'BROWSER_PROVIDER_INVALID', file: null, message: 'Only diagram contractVersion 1 is supported.' }]);
});

it('requires diagram kinds to be unique non-empty strings', () => {
  expect(validateBrowserProviders({ browserProviders: [{ ...diagram, kinds: [] }], integrity }))
    .toEqual([{ code: 'BROWSER_PROVIDER_INVALID', file: null, message: 'Diagram kinds must be unique non-empty strings.' }]);
});

it('requires portable unique browser-provider IDs', () => {
  const used = new Set(['plugin.taken']);
  for (const id of [undefined, '', 'Plugin.upper', 'plugin/taken', 'plugin.taken']) {
    expect(validBrowserProviderId(id, used)).toBe(false);
  }
  expect(validBrowserProviderId('plugin.new-1', used)).toBe(true);
  expect([...used]).toEqual(['plugin.taken']);
});

it('supports only the published chart and diagram contract versions', () => {
  expect(supportsBrowserProviderContract('chart', 1)).toBe(true);
  expect(supportsBrowserProviderContract('diagram', 1)).toBe(true);
  expect(supportsBrowserProviderContract('diagram', 2)).toBe(false);
  expect(supportsBrowserProviderContract('constructor', 1)).toBe(false);
  expect(supportsBrowserProviderContract(null, 1)).toBe(false);
});
