// @vitest-environment node
/**
 * The headless `./interactive-ui/manifests` entry point. Nothing imported it directly: a manifest
 * dropped from `ALL_MANIFESTS`, or an order that disagrees with the React registry's fallback order,
 * would make search/describe tooling rank or miss a component while every provider test stayed green.
 */
import { describe, expect, it } from 'vitest';
import * as manifests from '../manifests.js';
import * as native from '../providers/native/data-table.manifest.js';
import * as table from '../providers/shadcn/data-table.manifest.js';
import * as button from '../providers/shadcn/action-button.manifest.js';
import * as checkbox from '../providers/shadcn/checkbox-field.manifest.js';
import * as radio from '../providers/shadcn/radio-group-field.manifest.js';
import * as text from '../providers/shadcn/text-input-field.manifest.js';
import * as select from '../providers/shadcn/select-field.manifest.js';
import * as card from '../providers/shadcn/content-card.manifest.js';
import * as charts from '../../charts/wire.js';

const providerExports = { ...native, ...table, ...button, ...checkbox, ...radio, ...text, ...select, ...card, ...charts };

const EXPECTED_ORDER = [
  'shadcn.data-table', 'native.data-table', 'shadcn.button', 'shadcn.checkbox', 'shadcn.radio-group',
  'shadcn.text-input', 'shadcn.select', 'shadcn.card', 'recharts.bar-chart', 'recharts.line-chart', 'recharts.pie-chart',
];

describe('interactive-ui manifests entry point', () => {
  it('lists every manifest exactly once, shadcn data-table preferred over the native fallback', () => {
    expect(manifests.ALL_MANIFESTS.map((m) => m.id)).toEqual(EXPECTED_ORDER);
  });

  it('lists the canonical provider manifests with their own props schemas', () => {
    const exported = Object.entries(providerExports).filter(([name]) => name.endsWith('Manifest')).map(([, value]) => value);
    expect(new Set(exported)).toEqual(new Set(manifests.ALL_MANIFESTS));
    const pairs: Array<[keyof typeof providerExports, keyof typeof providerExports]> = [
      ['nativeDataTableManifest', 'nativeDataTablePropsSchema'], ['shadcnDataTableManifest', 'shadcnDataTablePropsSchema'],
      ['shadcnButtonManifest', 'shadcnButtonPropsSchema'], ['shadcnCheckboxManifest', 'shadcnCheckboxPropsSchema'],
      ['shadcnRadioGroupManifest', 'shadcnRadioGroupPropsSchema'], ['shadcnTextInputManifest', 'shadcnTextInputPropsSchema'],
      ['shadcnSelectManifest', 'shadcnSelectPropsSchema'], ['shadcnCardManifest', 'shadcnCardPropsSchema'],
      ['rechartsBarChartManifest', 'rechartsBarChartPropsSchema'], ['rechartsLineChartManifest', 'rechartsLineChartPropsSchema'],
      ['rechartsPieChartManifest', 'rechartsPieChartPropsSchema'],
    ];
    for (const [manifest, schema] of pairs) {
      expect((providerExports[manifest] as { propsSchema: unknown }).propsSchema, manifest).toBe(providerExports[schema]);
    }
  });

  it('declares the same order as the React registry, so search rank and fallback order agree', async () => {
    const { DEFAULT_INTERACTIVE_UI_REGISTRY } = await import('../index.js');
    // The registry adds only the generic chart entry after the legacy wire set.
    expect(DEFAULT_INTERACTIVE_UI_REGISTRY.list().map((entry) => entry.id)).toEqual([...manifests.ALL_MANIFESTS.map((m) => m.id), 'chart.spec']);
  });
});

it('uses the neutral core wire schema owner without claiming a built-in Recharts runtime', async () => {
  const { chartWireManifests } = await import('../../charts/index.js');
  const charts = manifests.ALL_MANIFESTS.filter(({ capabilities }) => capabilities.includes('chart'));
  expect(charts).toEqual(chartWireManifests);
  expect(charts.map(({ provider }) => provider)).toEqual(['core.table', 'core.table', 'core.table']);
});
