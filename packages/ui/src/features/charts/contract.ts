/** Chart spec validation. The provider ABI lives in `@jini-ai/core/contracts/charts`. */
import { z } from 'zod/v3';
import type { ChartModel, ChartSpec, ChartValue } from '@jini-ai/core/contracts/charts';

const chartValueSchema: z.ZodType<ChartValue> = z.lazy(() => z.union([
  z.string(), z.number().finite(), z.boolean(), z.null(), z.array(chartValueSchema), z.record(chartValueSchema),
]));
const formatSchema = z.object({ style: z.literal('percent').optional(), locale: z.string().optional(), notation: z.enum(['standard', 'compact']).optional(), precision: z.number().int().min(0).max(20).optional() }).strict();
const axisSchema = z.object({ label: z.string().optional(), format: formatSchema.optional() }).strict();

const columnSchema = z.object({
  meaning: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('date') }).strict(),
    z.object({ kind: z.literal('currency'), code: z.string().regex(/^[A-Z]{3}$/) }).strict(),
    z.object({ kind: z.literal('percent'), scale: z.enum(['fraction', 'whole']) }).strict(),
    z.object({ kind: z.literal('number') }).strict(),
  ]).optional(),
  missing: z.enum(['gap', 'zero']).optional(),
}).strict();

/** Serializable, provider-neutral specification; kind admission belongs to each provider. */
export const chartSpecSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  native: z.record(chartValueSchema).optional(),
  kind: z.string().min(1),
  data: z.array(z.record(chartValueSchema)),
  columns: z.record(columnSchema).optional(),
  categoryKey: z.string().optional(),
  series: z.array(z.object({ key: z.string(), label: z.string().optional(), color: z.string().optional() }).strict()),
  title: z.string().optional(),
  description: z.string().optional(),
  axes: z.object({ x: axisSchema.optional(), y: axisSchema.optional(), y2: axisSchema.optional() }).strict().optional(),
  format: formatSchema.optional(),
  totals: z.record(chartValueSchema).optional(),
  provider: z.string().min(1).optional(),
}).strict();

/** Upgrade legacy specs at the render boundary. Never unpack adapter namespaces. */
export function toChartModel(spec: ChartSpec): ChartModel {
  if (!('schemaVersion' in spec)) return { ...spec, schemaVersion: 1 };
  if (spec.schemaVersion !== 1) throw new RangeError('Unsupported chart schema version');
  return spec as ChartModel;
}
