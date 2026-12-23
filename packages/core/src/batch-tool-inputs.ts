/** Shared sequential batching. Each merged item re-enters the invoking executor's gates. */
import { createToolRegistry, isReadOnlyTool, type ToolHandler, type ToolRegistration } from './tool-registry.js';
import { ToolInputError } from './tool-input-errors.js';
import { canonicalizeToolInputKeys, normalizeToolInput } from './tool-input-normalization.js';

/** One tool that accepts `items`. `itemDefaults` sit under the caller's own fields: a batch that
 *  returns every item's full body could overflow one tool result, so a reader can default to a
 *  smaller window per item that the caller may still raise. */
export interface BatchableTool {
  readonly toolId: string;
  /** A domain that owns a combined approval plan receives the whole normalized batch once. */
  readonly mode?: 'items' | 'plan';
  readonly maxItems?: number;
  readonly itemDefaults?: Readonly<Record<string, unknown>>;
  /** Host-specific result constraints, checked on the normalized item before its handler runs. */
  readonly validateItem?: (required: { input: unknown }) => void;
}

/** Where every batch descriptor's appended guidance starts. */
export const BATCH_GUIDANCE_MARKER = " Batch: ";
const BATCH_GUIDANCE_END = "one item's failure does not stop the others.";

/** A description without {@link batchDescriptorFor}'s appended guidance, wherever it sits (a merged
 * description may carry several), e.g. for a search index: the same boilerplate on most tools would
 * otherwise dilute relevance. Other text is kept. @complexity O(n) in the description length. */
export function withoutBatchGuidance({ description }: { description: string }, _optional = {}): string {
  return description.split(`${BATCH_GUIDANCE_MARKER}to do several at once,`).map((part, index) => {
    if (index === 0) return part;
    const end = part.indexOf(BATCH_GUIDANCE_END);
    return end === -1 ? `${BATCH_GUIDANCE_MARKER}to do several at once,${part}` : part.slice(end + BATCH_GUIDANCE_END.length);
  }).join("");
}

const ITEM_NEEDS = " Each item needs ";
const ITEM_NEEDS_END = " (inside each item).";
// Keep discovery requirements through descriptor/schema spreads without adding wire-schema keys.
const BATCH_ITEM_REQUIRED_FIELDS = Symbol('batchItemRequiredFields');

/** Shared by item and plan descriptions so neither can make single calls look argument-free. */
function singleCallGuidance({ fields }: { fields: readonly string[] }, _options = {}): string {
  return fields.length > 0 ? `Single call requires: ${fields.join(', ')}. ` : '';
}

/** The original top-level `required` fields retained by {@link batchDescriptorFor} as schema metadata.
 * A batch schema declares no top-level `required`, so a discovery signature built from it alone
 * makes a single call look argument-free and the model sends `{}` — this recovers them.
 * @returns The moved field names in order; [] for a non-batch schema or a tool that required none.
 * @complexity O(r) time and space for r required fields; pure. */
export function batchItemRequiredFields({ inputSchema }: { inputSchema: unknown }, _optional = {}): string[] {
  if (!isPlainObject(inputSchema)) return [];
  const schema = inputSchema as { [BATCH_ITEM_REQUIRED_FIELDS]?: readonly string[] };
  return [...(schema[BATCH_ITEM_REQUIRED_FIELDS] ?? [])];
}

/** Used when a {@link BatchableTool} names no `maxItems`. */
export const DEFAULT_MAX_BATCH_ITEMS = 25;

/** One item's outcome. `error` is the domain's own message without the appended input schema,
 *  which the tool already publishes and which would otherwise repeat once per failed item. */
export type BatchItemResult = {
  readonly index: number;
  /** Keep result shapes intact and make rewrite notes visible in plain and MCP tool results. */
  readonly notes?: readonly string[];
} & (
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string; readonly result?: unknown }
);

interface BatchPreviewImage {
  readonly type: 'image'; readonly mimeType: string; readonly data: string;
  readonly title?: string; readonly href?: string;
}

/** What a batch call returns. A failed item never stops the ones after it. */
export interface BatchResult {
  readonly batch: true;
  readonly outcome: 'completed' | 'partial_failure' | 'error';
  readonly isError?: true;
  readonly total: number;
  readonly succeeded: number;
  readonly declined: number;
  readonly failed: number;
  readonly results: readonly BatchItemResult[];
  /** Bounded previews outside item JSON, with a text summary for MCP consumers. */
  readonly content?: readonly ({ readonly type: 'text'; readonly text: string } | BatchPreviewImage)[];
}

/** Classify a batch result, including legacy envelopes, without dropping per-item evidence.
 * @returns Undefined for non-batches; error when every item failed, partial_failure for a mix.
 * @complexity O(n) in per-item results; no effects.
 */
export function batchOutcomeFor({ output }: { output: unknown }, _options = {}): BatchResult['outcome'] | undefined {
  if (!isPlainObject(output) || output.batch !== true || !Array.isArray(output.results) || output.results.length === 0) return undefined;
  // An older envelope returned a declined item as `ok: true`; the refusal in its result still counts.
  const failed = output.results.filter(item => isPlainObject(item) && (item.ok === false || isDeclinedResult(item.result))).length;
  return outcomeFor({ failed, total: output.results.length });
}

/** Shared model-facing outcome for a failed batch. Image replies carry the same item evidence in
 * an extra text block, without serializing the existing content blocks (and their image bytes).
 * @returns Undefined for ordinary results or a fully successful batch.
 * @complexity O(n) for item classification, plus serialization of image-bearing batch evidence.
 */
export function projectFailedBatch({ output }: { output: unknown }, _options = {}) {
  if (!isPlainObject(output)) return undefined;
  const outcome = batchOutcomeFor({ output });
  if (outcome !== 'partial_failure' && outcome !== 'error') return undefined;
  const fields = { status: outcome, outcome, isError: true as const };
  const { content, ...evidence } = output;
  const imageContent = Array.isArray(content) && content.some(block => batchPreviewImage(block) !== undefined)
    ? [...content as unknown[], { type: 'text' as const, text: JSON.stringify({ ...evidence, ...fields }) }]
    : undefined;
  return { fields, imageContent, output: { ...output, ...fields } };
}

/** No failure completes the batch, all failing is an error, anything between is partial. */
function outcomeFor({ failed, total }: { failed: number; total: number }): BatchResult['outcome'] {
  if (failed === 0) return 'completed';
  return failed === total ? 'error' : 'partial_failure';
}

/** A JSON object: not null, not an array. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ObjectSchema {
  readonly type?: unknown;
  readonly required?: readonly string[];
  readonly allOf?: readonly unknown[];
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

/** Single calls keep their requirements; batches may supply shared fields through normalization. */
function singleCallConstraints({ schema, requiredFields }: {
  schema: ObjectSchema; requiredFields: readonly string[];
}, _optional: Record<string, never> = {}): Pick<ObjectSchema, 'allOf'> {
  if (requiredFields.length === 0) return {};
  // Requiring every field inside each item would reject legacy batches that inherit shared fields.
  return { allOf: [...(schema.allOf ?? []), {
    // Example synthesis starts with the first arm. A batch item still needs its tool fields.
    anyOf: [{ required: [...requiredFields] }, { required: ['items'] }],
  }] };
}

/**
 * The descriptor a batchable tool publishes: its own schema plus an `items` array, its top-level
 * `required` list enforced for single calls, retained as metadata and described on required
 * properties (a batch call sets those per item or once at the top level through the declared
 * legacy normalization), and batch guidance appended to its description.
 *
 * @param required.descriptor - The tool's registered descriptor.
 * @param required.tool - Its batch settings.
 * @returns A new descriptor; the input is not mutated.
 * @throws {Error} If the tool publishes no object schema, or already has an `items` property
 * (the batch field would shadow it) — both developer errors caught at composition time.
 * @complexity O(p + r) time and space for p top-level properties and r required fields.
 */
export function batchDescriptorFor(
  { descriptor, tool }: { descriptor: ToolRegistration["descriptor"]; tool: BatchableTool },
  _optional: Record<string, never> = {},
): ToolRegistration["descriptor"] {
  const schema = descriptor.inputSchema as ObjectSchema | undefined;
  if (!isPlainObject(schema) || !isPlainObject(schema.properties)) {
    throw new Error(`batch-tool-inputs.ts: '${descriptor.id}' publishes no object inputSchema, so it cannot take items`);
  }
  if (Object.hasOwn(schema.properties, "items")) {
    throw new Error(`batch-tool-inputs.ts: '${descriptor.id}' already has an 'items' input, so the batch field would shadow it`);
  }
  const maxItems = tool.maxItems ?? DEFAULT_MAX_BATCH_ITEMS;
  const requiredFields = schema.required ?? [];
  const requiredNames = new Set(requiredFields);
  const properties = Object.fromEntries(Object.entries(schema.properties).map(([name, property]) => [
    name,
    requiredNames.has(name) && isPlainObject(property)
      ? { ...property, description: `Required for a single call (or set it in each item). ${property.description ?? ""}` }
      : property,
  ]));
  const rest = { ...schema };
  delete rest.required;
  const needs = requiredFields.length > 0 ? `${ITEM_NEEDS}${requiredFields.join(", ")}${ITEM_NEEDS_END}` : "";
  // Inside the removable guidance so search keeps only the authored description and signature.
  const singleNeeds = singleCallGuidance({ fields: requiredFields });
  const items = {
    type: "array",
    minItems: 1,
    maxItems,
    description:
      `Batch: up to ${maxItems} inputs run in ONE call, in order. Each item takes the same fields as a single call; ` +
      `Canonical shape: {items:[{...}, ...]} only. Legacy shared top-level fields are normalized into each item before execution; an item's own value wins. Each item is validated and authorized individually.${needs}`,
    items: { type: "object", description: "Each item takes the fields of a single call. Do not nest another items array." },
  };
  return {
    ...descriptor,
    description:
      `${descriptor.description ?? ""}${BATCH_GUIDANCE_MARKER}to do several at once, pass items: [{...}, ...] (up to ${maxItems}) in ONE call instead of one call per item. ` +
      "Canonical shape: {items:[{...}, ...]} only. Legacy shared top-level fields are normalized into each item; item values win. " +
      singleNeeds +
      "Returns { batch: true, outcome: completed | partial_failure | error, total, succeeded, declined, failed, results: [{ index, ok, result | error }] } in input order; one item's failure does not stop the others.",
    inputSchema: {
      ...rest, ...singleCallConstraints({ schema, requiredFields }),
      [BATCH_ITEM_REQUIRED_FIELDS]: [...requiredFields], properties: { ...properties, items },
    },
  };
}

/** The domain message without `withSchemaOnRejection`'s appended schema: the text before the
 * first schema marker, or the whole message when no schema was appended. */
function itemErrorMessage({ error, toolId }: { error: unknown; toolId: string }): string {
  const message = error instanceof Error ? error.message : String(error);
  const schemaAt = message.indexOf(` Schema for '${toolId}': `);
  return schemaAt === -1 ? message : message.slice(0, schemaAt);
}

/** Validates the batch half of an input and returns its items, or throws a caller-actionable error. */
function readItems({ items, toolId, maxItems }: { items: unknown; toolId: string; maxItems: number }): readonly Record<string, unknown>[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ToolInputError({ message: `${toolId}: 'items' must be a non-empty array of inputs` });
  }
  if (items.length > maxItems) {
    throw new ToolInputError({ message: `${toolId}: 'items' has ${items.length} entries; the most one call takes is ${maxItems}. Split them into several calls.` });
  }
  const bad = items.findIndex((item) => !isPlainObject(item));
  if (bad !== -1) throw new ToolInputError({ message: `${toolId}: items[${bad}] must be an object of this tool's input fields` });
  return items as Record<string, unknown>[];
}

/** Defaults < shared fields < item, after resolving spellings independently in each layer.
 * Domain aliases, scalar conversion and closed-schema rejection run on the final merged input.
 * @throws ToolInputError on a collision within any layer or invalid final input.
 * @complexity Three bounded schema walks plus the registered normalizer's cost.
 */
async function normalizeBatchItem({ registration, defaults, shared, item }: {
  registration: ToolRegistration; defaults: Readonly<Record<string, unknown>> | undefined;
  shared: Record<string, unknown>; item: Record<string, unknown>;
}) {
  const schema = registration.descriptor.inputSchema;
  const layers = [defaults ?? {}, shared, item].map(input => canonicalizeToolInputKeys({ input, schema }));
  const input = { ...layers[0]!.input, ...layers[1]!.input, ...layers[2]!.input };
  const normalized = await normalizeToolInput({ input, registration });
  return { input: normalized.input, notes: [...layers.flatMap(layer => layer.notes), ...normalized.notes] };
}

/** Enforce single-call requirements from the wrapped tool's own schema at the runtime boundary.
 * Normalize first so repaired spellings and domain aliases satisfy them.
 * @throws ToolInputError with every required name/type when any required value is missing.
 * @complexity O(r) for r required fields, plus the existing normalization; no effects.
 */
async function normalizeSingleBatchInput({ input, registration }: { input: Record<string, unknown>; registration: ToolRegistration }) {
  const normalized = await normalizeToolInput({ input, registration });
  const value = normalized.input;
  const schema = registration.descriptor.inputSchema as ObjectSchema;
  const required = schema.required ?? [];
  if (!isPlainObject(value) || required.every(name => value[name] !== undefined)) return normalized;
  const missing = required.filter(name => value[name] === undefined);
  const fields = required.map(name => `${name} (${schemaTypeLabel(schema.properties?.[name])})`);
  throw new ToolInputError({ message: `${registration.descriptor.id}: missing required inputs: ${missing.join(', ')}. Required inputs: ${fields.join(', ')}.` });
}

/** A property's declared JSON type, `a | b` for a type list, `unknown` when undeclared. */
function schemaTypeLabel(property: unknown): string {
  const type = isPlainObject(property) ? property.type : undefined;
  if (Array.isArray(type)) return type.join(' | ');
  return typeof type === 'string' ? type : 'unknown';
}

/** A batch result is one JSON value, so an item's MCP `image` block would reach the model and the
 * chat as base64 text (a 20-item import batch, 20 previews). Keep images outside item JSON; a
 * bounded top-level envelope carries previews, while each item's text retains its saved result. */
function withoutItemImages(output: unknown): unknown {
  if (!isPlainObject(output) || !Array.isArray(output.content)) return output;
  const content = output.content.filter((block: unknown) => !isPlainObject(block) || block.type !== 'image');
  return content.length === output.content.length ? output : { ...output, content };
}

/** Collect at most four previews and two million serialized image characters per batch. Saved-media
 * text stays in every item even when a preview exceeds this delivery budget.
 * @complexity O(b) content blocks per item, O(1) retained preview count and bounded byte space. */
function collectBatchImages({ output, images }: { output: unknown; images: BatchPreviewImage[] }): void {
  if (!isPlainObject(output) || !Array.isArray(output.content) || images.length >= 4) return;
  let bytes = images.reduce((sum, image) => sum + JSON.stringify(image).length, 0);
  for (const block of output.content) {
    const image = batchPreviewImage(block);
    const imageBytes = image ? JSON.stringify(image).length : 0;
    if (!image || bytes + imageBytes > 2_000_000) continue;
    images.push(image);
    bytes += imageBytes;
    if (images.length >= 4) return;
  }
}

/** Retain only the existing image-delivery fields, never arbitrary nested plugin properties. */
function batchPreviewImage(block: unknown): BatchPreviewImage | undefined {
  if (!isPlainObject(block) || block.type !== 'image' || typeof block.mimeType !== 'string' || typeof block.data !== 'string') return undefined;
  return { type: 'image', mimeType: block.mimeType, data: block.data,
    ...(typeof block.title === 'string' ? { title: block.title } : {}),
    ...(typeof block.href === 'string' ? { href: block.href } : {}) };
}

/** Classify one returned output without dropping error payloads or normalization notes.
 * @complexity O(n) for a nested batch's n results; retaining its notes is O(1); no effects.
 */
function batchItemResult({ index, output, notes }: { index: number; output: unknown; notes: readonly string[] }, _options = {}): BatchItemResult {
  if (isDeclinedResult(output)) {
    return { index, ok: false, error: 'The person declined the item.', result: output, ...batchNotes(notes) };
  }
  const outcome = batchOutcomeFor({ output });
  if (isPlainObject(output) && (output.isError === true || outcome === 'error' || outcome === 'partial_failure')) {
    return { index, ok: false, error: typeof output.error === 'string' ? output.error : 'item returned an error', result: output,
      ...batchNotes(notes) };
  }
  return { index, ok: true, result: output, ...batchNotes(notes) };
}

function isDeclinedResult(output: unknown): boolean {
  return isPlainObject(output) && output.cancelled === true;
}

function batchNotes(notes: readonly string[]): Pick<BatchItemResult, 'notes'> {
  return notes.length ? { notes } : {};
}

/** Summarize all item outcomes, retaining their order and evidence.
 * @complexity O(n) time and space for n results; no effects.
 */
function summarizeBatchResults({ results, images }: { results: BatchItemResult[]; images: BatchPreviewImage[] }, _options = {}): BatchResult {
  const succeeded = results.filter((result) => result.ok).length;
  const declined = results.filter((result) => !result.ok && isDeclinedResult(result.result)).length;
  const failed = results.length - succeeded - declined;
  const outcome = outcomeFor({ failed: failed + declined, total: results.length });
  const summary: BatchResult = {
    batch: true, outcome, ...(succeeded === 0 ? { isError: true as const } : {}),
    total: results.length, succeeded, declined, failed, results,
  };
  return images.length ? { ...summary, content: [{ type: 'text', text: JSON.stringify(summary) }, ...images] } : summary;
}

function planBatchRegistration(
  { registration, tool, descriptor, maxItems }: { registration: ToolRegistration; tool: BatchableTool; descriptor: ToolRegistration["descriptor"]; maxItems: number },
): ToolRegistration {
  const toolId = registration.descriptor.id;
  return {
    ...registration, descriptor: { ...descriptor,
      description: `${registration.descriptor.description ?? ''}${BATCH_GUIDANCE_MARKER}${singleCallGuidance({ fields: batchItemRequiredFields({ inputSchema: descriptor.inputSchema }) })}up to ${maxItems} inputs are normalized before authorization and passed to the existing combined approval plan.`,
    },
    // The plan owns one confirmation. Normalize every merged item before the outer gate so
    // its policy and planner receive the same targets; never execute items to preflight them.
    normalizeInput: async ({ input }) => {
      if (!Object.hasOwn(input, 'items')) return normalizeSingleBatchInput({ input, registration });
      const { items: rawItems, ...shared } = input;
      const items = readItems({ items: rawItems, toolId, maxItems });
      const normalized = [];
      for (const item of items) {
        const result = await normalizeBatchItem({ registration, defaults: tool.itemDefaults, shared, item });
        tool.validateItem?.({ input: result.input });
        normalized.push(result);
      }
      return { input: { items: normalized.map(item => item.input) }, notes: normalized.flatMap(item => item.notes) };
    },
  };
}

/**
 * Wraps one registration so it also accepts `items`. Single calls retain their handler.
 * Ordinary merged items re-enter the executor; plan batches normalize all items at the outer
 * gate and retain their combined approval handler.
 *
 * @param required.registration - The registration to extend (already approval-wrapped).
 * @param required.tool - Its batch settings.
 * @param optional.mode - `plan` normalizes every merged item before policy, leaving the
 * existing handler to prepare and confirm the combined plan once; `items` gates each item.
 * @returns The registration with {@link batchDescriptorFor}'s descriptor and a batch-aware handler.
 * @throws {Error} At composition time, per {@link batchDescriptorFor}. The returned handler throws
 * {@link ToolInputError} for a malformed `items`, and `AbortError` if the call is cancelled between
 * items; an item's own failure is reported in its result instead.
 * @complexity O(n) bounded normalization/target checks for n items, plus the existing
 * per-item executor or combined plan lifecycle. The default cap is 25.
 */
export function withBatchInput(
  { registration, tool }: { registration: ToolRegistration; tool: BatchableTool },
  { mode = tool.mode ?? 'items' }: { mode?: 'items' | 'plan' } = {},
): ToolRegistration {
  const toolId = registration.descriptor.id;
  const maxItems = tool.maxItems ?? DEFAULT_MAX_BATCH_ITEMS;
  const descriptor = batchDescriptorFor({ descriptor: registration.descriptor, tool });
  if (mode === 'plan') return planBatchRegistration({ registration, tool, descriptor, maxItems });
  const original = registration.handler;
  const itemRegistry = createToolRegistry({});
  itemRegistry.register(registration);
  const handler: ToolHandler = async (ctx, options) => {
    if (!isPlainObject(ctx.input) || !Object.hasOwn(ctx.input, "items")) return original(ctx, options);
    const { items: rawItems, ...shared } = ctx.input;
    const items = readItems({ items: rawItems, toolId, maxItems });
    const results: BatchItemResult[] = [];
    const images: BatchPreviewImage[] = [];
    for (const [index, item] of items.entries()) {
      ctx.signal.throwIfAborted();
      let notes: readonly string[] = [];
      try {
        const normalized = await normalizeBatchItem({ registration, defaults: tool.itemDefaults, shared, item });
        notes = normalized.notes;
        tool.validateItem?.({ input: normalized.input });
        if (!options?.invokeTool) throw new Error(`${toolId}: batch items require the gated ToolExecutor invocation port`);
        const output = await options.invokeTool({ toolId, input: normalized.input }, { registry: itemRegistry, batchItem: index });
        const result = batchItemResult({ index, output: withoutItemImages(output), notes: normalized.notes });
        results.push(result);
        if (result.ok) collectBatchImages({ output, images });
      } catch (error) {
        results.push({ index, ok: false, error: itemErrorMessage({ error, toolId }), ...batchNotes(notes) });
      }
    }
    return summarizeBatchResults({ results, images });
  };
  return { ...registration, descriptor, handler,
    // Domain normalization belongs to each merged item, not the incomplete shared layer.
    normalizeInput: async ({ input }) => Object.hasOwn(input, 'items')
      ? { input, notes: [] }
      : normalizeSingleBatchInput({ input, registration }),
  };
}

/**
 * Applies {@link withBatchInput} to every listed tool present in `registrations`; every other
 * registration is returned as the same object. A listed id that is not registered is skipped (a
 * domain may be absent in a narrower composition, e.g. a test building one domain).
 *
 * @param required.registrations - The assembled registration list.
 * @param optional.tools - Explicit host-owned batchable tool list.
 * @returns A new list in the same order.
 * @complexity O(r + b) for r registrations and b batchable tools.
 */
export function applyBatchInputs(
  { registrations }: { registrations: readonly ToolRegistration[] },
  { tools = [] }: { tools?: readonly BatchableTool[] } = {},
): ToolRegistration[] {
  const byId = new Map(tools.map((tool) => [tool.toolId, tool]));
  return registrations.map((registration) => {
    const tool = byId.get(registration.descriptor.id);
    return tool ? withBatchInput({ registration, tool }) : registration;
  });
}

/** A tool a host keeps single-call by default, with the one-line reason a reviewer reads. */
export interface BatchOptOut {
  readonly toolId: string;
  readonly reason: string;
}

/** Why a registration is, or is not, batched by default. */
export type BatchEligibility = 'batchable' | 'opted-out' | 'takes-items' | 'no-object-schema' | 'list-read';

/**
 * The default-on batch rule: every read-by-id and mutating tool takes `items` unless its host
 * opts it out. Structural exclusions need no host entry: a tool with no object schema cannot take
 * `items`, one that already has an `items` field would be shadowed by it, and a read-only tool with
 * no required input (a list or search) has no per-item target to batch.
 *
 * @param required.registration - The registration to classify.
 * @param optional.optOut - Host-owned tool ids kept single-call.
 * @returns The first matching reason, or `batchable`.
 * @complexity O(1) plus the schema's top-level `required` list; no effects.
 */
export function batchEligibilityFor(
  { registration }: { registration: ToolRegistration },
  { optOut = new Set<string>() }: { optOut?: ReadonlySet<string> } = {},
): BatchEligibility {
  const schema = registration.descriptor.inputSchema as ObjectSchema | undefined;
  if (optOut.has(registration.descriptor.id)) return 'opted-out';
  if (!isPlainObject(schema) || !isPlainObject(schema.properties)) return 'no-object-schema';
  if (Object.hasOwn(schema.properties, 'items')) return 'takes-items';
  const hasRequired = Array.isArray(schema.required) && schema.required.length > 0;
  return hasRequired || !isReadOnlyTool({ descriptor: registration.descriptor }) ? 'batchable' : 'list-read';
}

/**
 * Every registration {@link batchEligibilityFor} classifies as batchable, as {@link BatchableTool}
 * entries. A host's per-tool `settings` (a raised `maxItems`, item defaults, item validation) are
 * merged over the default entry; a settings entry never makes an ineligible tool batchable.
 *
 * @param required.registrations - The assembled registration list.
 * @param optional.optOut - Host-owned tools kept single-call, each with its reason.
 * @param optional.settings - Host-owned per-tool batch settings.
 * @returns The batchable tools, in registration order.
 * @complexity O(r + o + s) for r registrations, o opt-outs and s settings entries.
 */
export function defaultBatchableTools(
  { registrations }: { registrations: readonly ToolRegistration[] },
  { optOut = [], settings = [] }: { optOut?: readonly BatchOptOut[]; settings?: readonly BatchableTool[] } = {},
): BatchableTool[] {
  const optedOut = new Set(optOut.map((entry) => entry.toolId));
  const settingsById = new Map(settings.map((tool) => [tool.toolId, tool]));
  return registrations
    .filter((registration) => batchEligibilityFor({ registration }, { optOut: optedOut }) === 'batchable')
    .map((registration) => settingsById.get(registration.descriptor.id) ?? { toolId: registration.descriptor.id });
}
