export type { InteractiveComponentManifest } from './types.js';
export { InteractiveUiRegistry, type InteractiveComponentEntry } from './registry.js';

export { nativeDataTableManifest, nativeDataTablePropsSchema } from './providers/native/data-table.manifest.js';
export { DataTable as NativeDataTable } from './providers/native/data-table.js';
export { DATA_TABLE_STYLES, ensureDataTableStyles } from './table-styles.js';
export { tableCellProps, useDataTableStylesRef } from './table-cell.js';
export {
  numericColumnFractionDigits, tableCellDisplay, tableTotalsCells, TOTALS_ROW_LABEL, type TableCellDisplay,
} from './table-data.js';
export {
  shadcnDataTableManifest,
  shadcnDataTablePropsSchema,
  DataTable as ShadcnDataTable,
  shadcnButtonManifest,
  shadcnButtonPropsSchema,
  ActionButton,
  shadcnCheckboxManifest,
  shadcnCheckboxPropsSchema,
  CheckboxField,
  shadcnRadioGroupManifest,
  shadcnRadioGroupPropsSchema,
  RadioGroupField,
  shadcnTextInputManifest,
  shadcnTextInputPropsSchema,
  TextInputField,
  shadcnSelectManifest,
  shadcnSelectPropsSchema,
  SelectField,
  shadcnCardManifest,
  shadcnCardPropsSchema,
  ContentCard,
} from './providers/shadcn/index.js';
export {
  rechartsBarChartManifest, rechartsBarChartPropsSchema,
  rechartsLineChartManifest, rechartsLineChartPropsSchema,
  rechartsPieChartManifest, rechartsPieChartPropsSchema,
} from '../charts/wire.js';

import type { ComponentType } from 'react';
import { InteractiveUiRegistry, type InteractiveComponentEntry } from './registry.js';
import { nativeDataTableManifest } from './providers/native/data-table.manifest.js';
import { DataTable as NativeDataTable } from './providers/native/data-table.js';
import {
  shadcnDataTableManifest,
  DataTable as ShadcnDataTable,
  shadcnButtonManifest,
  ActionButton,
  shadcnCheckboxManifest,
  CheckboxField,
  shadcnRadioGroupManifest,
  RadioGroupField,
  shadcnTextInputManifest,
  TextInputField,
  shadcnSelectManifest,
  SelectField,
  shadcnCardManifest,
  ContentCard,
} from './providers/shadcn/index.js';
import { createChartProviderRegistry } from '../charts/registry.js';
import { createChartInteractiveRegistry } from '../charts/react.js';
import { createDiagramProviderRegistry } from '../diagrams/registry.js';
import { createDiagramInteractiveRegistry } from '../diagrams/react.js';

// Charts retain their wire IDs and validation while an unconfigured host renders the core table.
// Runtime providers belong to the host's admitted boot snapshot, never to the default registry.
// `chart.spec` is here too, so a saved multi-series chart still renders (as a table) in a host that
// has no provider snapshot. It stays out of `ALL_MANIFESTS`: that list is the legacy wire set.
const chartHosts = createChartInteractiveRegistry({ registry: new InteractiveUiRegistry({ entries: [] }), providers: createChartProviderRegistry({ providers: [] }) });
// Same reasoning as charts: `Diagram` exists with zero providers and renders the list fallback.
const diagramHosts = createDiagramInteractiveRegistry({ registry: new InteractiveUiRegistry({ entries: [] }), providers: createDiagramProviderRegistry({ providers: [] }) });

/**
 * Every provider currently registered, shadcn preferred over the dependency-free native fallback
 * for `data-table`/`table` — the same order `manifests.ts`'s `ALL_MANIFESTS` declares, so a
 * search result's rank and this registry's fallback order never disagree. A future provider
 * that only *some* consumers want (e.g. one with a heavier runtime dependency) should be added
 * with `.register()` by that consumer instead of appearing here unconditionally.
 *
 * Each `Component` is cast to `ComponentType<Record<string, unknown>>` — same reasoning as
 * `a2ui/catalog.ts`'s `ComponentSpec.propsSchema` doc: a concrete component's actual prop type is
 * narrower than a bare record (required `columns`/`rows`), and TypeScript is correctly
 * contravariant about that mismatch. The registry's own `propsSchema` (validated before a host
 * ever spreads wire props into one of these) is what actually guarantees the shape at the
 * boundary that matters — this cast doesn't weaken that, it only widens a type this file cannot
 * make TypeScript accept structurally.
 */
export const DEFAULT_INTERACTIVE_UI_REGISTRY = new InteractiveUiRegistry({ entries: [
  { ...shadcnDataTableManifest, Component: ShadcnDataTable as unknown as ComponentType<Record<string, unknown>> },
  { ...nativeDataTableManifest, Component: NativeDataTable as unknown as ComponentType<Record<string, unknown>> },
  { ...shadcnButtonManifest, Component: ActionButton as unknown as ComponentType<Record<string, unknown>> },
  { ...shadcnCheckboxManifest, Component: CheckboxField as unknown as ComponentType<Record<string, unknown>> },
  { ...shadcnRadioGroupManifest, Component: RadioGroupField as unknown as ComponentType<Record<string, unknown>> },
  { ...shadcnTextInputManifest, Component: TextInputField as unknown as ComponentType<Record<string, unknown>> },
  { ...shadcnSelectManifest, Component: SelectField as unknown as ComponentType<Record<string, unknown>> },
  { ...shadcnCardManifest, Component: ContentCard as unknown as ComponentType<Record<string, unknown>> },
  ...chartHosts.list(),
  ...diagramHosts.list(),
] satisfies InteractiveComponentEntry[] });
