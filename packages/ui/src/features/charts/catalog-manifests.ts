/** The one headless owner of chart catalog entries. The browser registry attaches components to
 * these exact entries; a server catalog serves them as they are. React-free and DOM-free.
 */
import { z } from 'zod/v3';
import type { InteractiveComponentManifest } from '../interactive-ui/types.js';
import { chartSpecSchema } from './contract.js';
import { type ChartKind } from '@jini-ai/core/contracts/charts';
import { orderChartProviders } from './provider-order.js';
import { chartCapability } from './registry.js';
import { chartSpecPropsSchema, chartWireManifests, LEGACY_CHART_KINDS } from './wire.js';

/** What a catalog needs to know about an admitted provider: no code, no URLs. */
export interface ChartCatalogProvider {
  readonly id: string;
  readonly kinds: readonly ChartKind[];
}

/** Stable id for the generic multi-series entry. It exists with zero providers (it renders as a table). */
export const CHART_SPEC_COMPONENT_ID = 'chart.spec';
/** Provider id the catalog reports when no admitted provider draws a kind. */
export const CHART_TABLE_PROVIDER = 'core.table';

type WireManifest = (typeof chartWireManifests)[number];

/** Legacy kinds keep their wire schema (shared by reference); other kinds take `{ spec }` of that kind. */
function kindPropsSchema(
  { kind }: { kind: ChartKind }, { wire }: { wire?: WireManifest | undefined } = {},
): z.ZodTypeAny {
  return wire?.propsSchema ?? z.object({ spec: chartSpecSchema.extend({ kind: z.literal(kind) }) }).passthrough();
}

/** The data shape of the kinds whose rows are not read like a bar chart's. */
const KIND_SHAPES: Readonly<Record<string, string>> = {
  funnel: 'funnel: one slice per category from the first series only, in row order, values zero or more',
  heatmap: 'heatmap: categories across, one row of cells per series, each series key a numeric column in every row',
  combo: 'combo: the first series as bars, the second (and any further) series as lines on a second right axis (axes.y2); needs two or more series',
};

function providerDescription(
  { kind, provider }: { kind: ChartKind; provider: string }, { wire }: { wire?: WireManifest | undefined } = {},
): string {
  const props = wire ? `Same props as ${wire.id} (one series)` : `Props: { spec } with spec.kind "${kind}"`;
  const shape = Object.hasOwn(KIND_SHAPES, kind) ? ` Data for ${KIND_SHAPES[kind]}.` : ` For several series use ${CHART_SPEC_COMPONENT_ID}.`;
  return `${kind} chart drawn by ${provider}. ${props}.${shape}`;
}

function specDescription({ kinds }: { kinds: readonly ChartKind[] }, _options: Record<string, never> = {}): string {
  const drawn = kinds.length > 0
    ? `Kinds the enabled chart providers draw: ${kinds.join(', ')}. Other kinds show the data as a table.`
    : 'No chart provider is enabled, so the data shows as a table.';
  const shapes = kinds.filter((kind) => Object.hasOwn(KIND_SHAPES, kind)).map((kind) => ` ${KIND_SHAPES[kind]}.`).join('');
  return 'Any chart from one neutral spec, with one or more series: { spec: { kind, data: rows, categoryKey, '
    + 'series: [{ key, label? }] } }. Use the category key and one value per series in each row. Declared columns may omit missing values. '
    + 'Optional columns keyed by data key declare meaning.kind (date, currency with code, percent with scale, or number) and missing (gap or zero). '
    + 'Use ISO dates or epoch milliseconds. Percent scale fraction means 1 is 100%; whole means 1 is 1%. '
    + 'For percentages, set spec.format.style to "percent" and pass fractions such as 0.0312 for 3.12%. '
    + `Set spec.provider to prefer one provider. ${drawn}${shapes}`;
}

function admitProviders(providers: readonly ChartCatalogProvider[], replace: boolean): ChartCatalogProvider[] {
  // Match registry replacement: each repeated ID takes its last registration's position.
  // Replacement is opt-in now; without `replace` a repeated ID throws, as the provider registry does.
  const byId = new Map<string, ChartCatalogProvider>();
  for (const provider of providers) {
    if (!replace && byId.has(provider.id)) throw new Error(`Duplicate chart provider id: ${provider.id}`);
    byId.delete(provider.id);
    byId.set(provider.id, provider);
  }
  return [...byId.values()];
}

function specManifest(
  admitted: readonly ChartCatalogProvider[], kinds: readonly ChartKind[], siteProvider: string | undefined,
): InteractiveComponentManifest {
  const preferred = admitted.find(({ id }) => id === siteProvider) ?? admitted[0];
  return {
    id: CHART_SPEC_COMPONENT_ID, provider: preferred?.id ?? CHART_TABLE_PROVIDER,
    capabilities: ['chart', 'chart-spec'], propsSchema: chartSpecPropsSchema,
    description: specDescription({ kinds }),
  };
}

/**
 * Build every chart entry for the current admitted providers:
 * - one `<provider>.<kind>-chart` entry per provider and kind it draws, in selection order;
 * - the legacy wire entries (unchanged ids, schemas and descriptions), reporting the selected provider;
 * - `chart.spec`, present even with no provider.
 * @complexity O(p + k * p) for k kinds and p providers.
 * @example chartCatalogManifests({ providers: [{ id: 'plugin.charts', kinds: ['bar'] }] }, { siteProvider: 'plugin.charts' })
 */
export function chartCatalogManifests(
  { providers }: { providers: readonly ChartCatalogProvider[] },
  { siteProvider, replace = false }: { siteProvider?: string | undefined; replace?: boolean } = {},
): readonly InteractiveComponentManifest[] {
  const admitted = admitProviders(providers, replace);
  const drawnKinds = [...new Set(admitted.flatMap(({ kinds }) => kinds))];
  const kinds = new Set([...LEGACY_CHART_KINDS, ...drawnKinds]);
  const manifests: InteractiveComponentManifest[] = [];
  for (const kind of kinds) {
    const capability = chartCapability({ kind });
    const wire = chartWireManifests.find((manifest) => manifest.capabilities.includes(capability));
    const propsSchema = kindPropsSchema({ kind }, { wire });
    const candidates = admitted.filter((provider) => provider.kinds.includes(kind));
    const selected = orderChartProviders({ candidates }, { siteProvider });
    // A provider literally named like a legacy prefix would mint the wire id twice; the wire entry wins.
    for (const { id } of selected.filter((provider) => `${provider.id}.${capability}` !== wire?.id)) manifests.push({
      id: `${id}.${capability}`, provider: id, capabilities: ['chart', capability, 'graph'], propsSchema,
      description: providerDescription({ kind, provider: id }, { wire }),
    });
    if (wire) manifests.push({ ...wire, provider: selected[0]?.id ?? CHART_TABLE_PROVIDER });
  }
  manifests.push(specManifest(admitted, drawnKinds, siteProvider));
  return manifests;
}
