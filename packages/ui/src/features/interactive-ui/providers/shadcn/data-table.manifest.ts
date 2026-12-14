import { z } from 'zod/v3';
import { nativeDataTableManifest, nativeDataTablePropsSchema } from '../native/data-table.manifest.js';
import type { InteractiveComponentManifest } from '../../types.js';

/**
 * Same required wire shape as `native.data-table` (see that manifest), plus optional local
 * sorting/paging settings — shared capabilities, so
 * `resolveByCapability('data-table')` returns both, proving the fallback-chain mechanic across
 * two real providers. `.passthrough()` for the same reason as that manifest: an A2UI-embedded
 * instance may carry an `action` prop this schema doesn't itself validate.
 */
export const shadcnDataTablePropsSchema = nativeDataTablePropsSchema.extend({
  sortable: z.boolean().optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

export const shadcnDataTableManifest: InteractiveComponentManifest = {
  id: 'shadcn.data-table',
  provider: 'shadcn',
  capabilities: [...nativeDataTableManifest.capabilities],
  propsSchema: shadcnDataTablePropsSchema,
  description: 'Preferred styled table for tabular data, spreadsheets and lists of records: columns + rows, optional totals row, optional row click. Dashboard look: rounded frame, sticky muted header, hairline row dividers, hover, right-aligned grouped numbers, truncated long text and empty state. Client-side column sorting (sortable defaults to true); optional pageSize (1–100) enables paging. Styles load with the component; @jini-ai/ui/interactive-ui.css carries the same rules.',
};
