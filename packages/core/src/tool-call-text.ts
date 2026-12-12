/**
 * Model-facing call instructions and compact argument signatures shared across discovery transports.
 * The daemon route and an MCP host name the same contract the same way. Pure text: no I/O,
 * no ids minted, no clock, no `node:` import.
 */

import { batchItemRequiredFields } from './batch-tool-inputs.js';

/** The fixed tail of every unknown-tool answer: where the model finds a real id. */
const DISCOVERY_SENTENCE = 'Find tools with search_tools.';

/**
 * The sentence for a tool id that is not registered.
 *
 * `candidates` are the registered ids closest to what the caller typed (the caller ranks them; this
 * function only words them). The sentence never says the call was denied: nothing was refused, the
 * tool does not exist.
 *
 * @param required.toolId - The id the caller used, shown verbatim in quotes.
 * @param required.candidates - Closest registered ids, closest first; empty for none.
 * @returns `There is no tool named "x". Closest names: a, b. Find tools with search_tools.` or, with no candidates,
 *   `There is no tool named "x". Find tools with search_tools.`
 * @complexity O(c) for c candidates; no effects.
 */
export function unknownToolSentence(
  { toolId, candidates }: { readonly toolId: string; readonly candidates: readonly string[] },
  _optional: Record<string, never> = {},
): string {
  const closest = candidates.length > 0 ? ` Closest names: ${candidates.join(', ')}.` : '';
  return `There is no tool named "${toolId}".${closest} ${DISCOVERY_SENTENCE}`;
}

/**
 * The sentence for an id that names a group of tools, not one tool. The caller lists only members its own
 * registry holds; this function only words them. Like {@link unknownToolSentence} it never says the call was
 * denied: nothing was refused and nothing ran.
 *
 * @param required.familyId - The group id the caller used, shown verbatim in quotes.
 * @param required.members - The registered member ids to call instead, in the order to show them.
 * @returns `"fam" is a group of tools, not one tool. Call one of: fam.a, fam.b.`
 * @complexity O(m) for m members; no effects.
 */
export function toolFamilySentence(
  { familyId, members }: { readonly familyId: string; readonly members: readonly string[] },
  _optional: Record<string, never> = {},
): string {
  return `"${familyId}" is a group of tools, not one tool. Call one of: ${members.join(', ')}.`;
}

/** The two gateway tools a caller falls back to when a tool is not published as its own tool. */
const GATEWAY_TOOL = 'execute_delegated_tool';
const READONLY_GATEWAY_TOOL = 'execute_readonly_delegated_tool';

/**
 * How to call one tool, written the way the model must type it.
 *
 * A published tool is called by its wire name (the name the transport assigned, which is not always its
 * registry id: ids with dots, hyphens or over the length limit are published as `tool_<readable>_<hash>`).
 * Any other tool is called through the gateway, which takes the registry id. The two forms never mix: the
 * wire name appears only in the first, the registry id only inside the gateway call.
 *
 * @param required.toolId - The registry id; used only in the gateway form.
 * @param optional.wireName - The name the publisher assigned; present means "call it directly".
 * @param optional.readOnly - A read-only tool goes through the read-only gateway.
 * @param optional.input - Arguments to show; omitted, the direct form has none and the gateway form shows `{}`.
 * @returns `name`, `name({...})`, or `execute_delegated_tool({"toolId":"id","input":{...}})`.
 * @complexity O(s) for s bytes of serialized input; no effects.
 */
export function toolCallText(
  { toolId }: { readonly toolId: string },
  { wireName, readOnly = false, input }: { readonly wireName?: string; readonly readOnly?: boolean; readonly input?: unknown } = {},
): string {
  if (wireName !== undefined) return input === undefined ? wireName : `${wireName}(${JSON.stringify(input)})`;
  const gateway = readOnly ? READONLY_GATEWAY_TOOL : GATEWAY_TOOL;
  return `${gateway}(${JSON.stringify({ toolId, input: input ?? {} })})`;
}

/** Search hits carry this compact argument line instead of the full input schema: a full schema
 * on every hit doubled search output (7,988 -> 16,381 bytes for ten theme hits) on every search,
 * every run, while the first call only needs each required name and its type. */
export const MAX_SIGNATURE_BYTES = 300;
const DESCRIBE = 'call describe_tool for the arguments';
const MAX_ENUM_CHARS = 60;

type Schema = Record<string, unknown>;

function isSchema(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function scalarType(schema: Schema): string {
  // 5 Whys Root — the declared type alone hides the literal that selects a union variant.
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.map(value => JSON.stringify(value)).join('|');
    return values.length <= MAX_ENUM_CHARS ? values : 'enum';
  }
  return typeof schema.type === 'string' ? schema.type : 'any';
}

/** One nesting level: `{label: string, value?: string}`. Deeper shapes print their bare type. */
function objectShape(schema: Schema): string | undefined {
  if (!isSchema(schema.properties)) return undefined;
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields = Object.entries(schema.properties).map(([name, field]) =>
    `${name}${required.includes(name) ? '' : '?'}: ${isSchema(field) ? scalarType(field) : 'any'}`);
  return `{${fields.join(', ')}}`;
}

function typeLabel(schema: unknown): string {
  if (!isSchema(schema)) return 'any';
  if (schema.type === 'array') return `array<${isSchema(schema.items) ? objectShape(schema.items) ?? scalarType(schema.items) : 'any'}>`;
  return objectShape(schema) ?? scalarType(schema);
}

/** Where the required names live: the schema itself, the first `anyOf` alternative (the primary
 * form; others are aliases), or the items description a batch wrapper moved them into. */
function requiredNames(schema: Schema): { names: string[]; alternatives: boolean } {
  if (Array.isArray(schema.required) && schema.required.length > 0) return { names: schema.required.map(String), alternatives: false };
  const first: unknown = Array.isArray(schema.anyOf) ? schema.anyOf[0] : undefined;
  if (isSchema(first) && Array.isArray(first.required)) return { names: first.required.map(String), alternatives: true };
  const batch = batchItemRequiredFields({ inputSchema: schema });
  return { names: batch.length > 0 ? batch : serializedBatchRequirements(schema), alternatives: false };
}

/** A stored batch schema still declares the "items or single-call fields" alternative after
 * serialization removes the in-memory batch metadata. */
function serializedBatchRequirements(schema: Schema): string[] {
  if (!Array.isArray(schema.allOf)) return [];
  for (const constraint of schema.allOf) {
    if (!isSchema(constraint) || !Array.isArray(constraint.anyOf) || constraint.anyOf.length !== 2) continue;
    // 5 Whys Root — JSON drops the batch metadata, and example synthesis puts single-call fields first.
    const arms = constraint.anyOf.map(stringRequirements);
    const batch = arms.findIndex(fields => fields.length === 1 && fields[0] === 'items');
    if (batch !== -1) return arms[1 - batch]!;
  }
  return [];
}

function stringRequirements(schema: unknown): string[] {
  if (!isSchema(schema) || !Array.isArray(schema.required) || !schema.required.every(name => typeof name === 'string')) return [];
  return schema.required as string[];
}

function signatureFields(inputSchema: Schema, properties: Schema) {
  const { names, alternatives } = requiredNames(inputSchema);
  const required = names.map(name => `${name}: ${typeLabel(properties[name])}`);
  const optional = Object.keys(properties).filter(name => !names.includes(name)).map(name => `${name}?: ${typeLabel(properties[name])}`);
  const suffix = alternatives ? ' (other forms: describe_tool)' : '';
  const full = [...required, ...optional].join(', ') + suffix;
  return { full, required: required.join(', ') };
}

function boundedSignature(full: string, required: string): string {
  if (byteLength(full) <= MAX_SIGNATURE_BYTES) return full;
  const requiredOnly = `${required}; optional fields: describe_tool`;
  return byteLength(requiredOnly) <= MAX_SIGNATURE_BYTES ? requiredOnly : DESCRIBE;
}

function unionSignature(arms: unknown): string | undefined {
  if (!Array.isArray(arms) || arms.length === 0) return undefined;
  const full: string[] = [];
  const required: string[] = [];
  for (const arm of arms) {
    // 5 Whys Root — skipping an unsupported arm would advertise only part of the accepted input.
    if (!isSchema(arm) || !isSchema(arm.properties)) return undefined;
    const fields = signatureFields(arm, arm.properties);
    full.push(`{${fields.full}}`);
    required.push(`{${fields.required}}`);
  }
  return boundedSignature(full.join(' | '), required.join(' | '));
}

/**
 * A bounded one-line argument signature for a search hit, e.g. `themeId: string, includeTrash?: boolean`.
 * Required fields come first; optional ones are dropped before the line exceeds the byte cap, and a
 * line whose required part alone is too long tells the model to call describe_tool.
 * Without top-level properties, anyOf/oneOf object variants share one byte budget. Keep each
 * arm in braces and drop optional fields across all arms together before deferring to describe_tool.
 * @returns The signature, or undefined for a schema-less or non-object descriptor.
 * @complexity O(p + e) for p properties and e enum values; pure.
 */
export function inputSignature({ inputSchema }: { inputSchema: unknown }, _optional: Record<string, never> = {}): string | undefined {
  if (!isSchema(inputSchema)) return undefined;
  // 5 Whys Root — unions put fields on each arm, while aliases share top-level properties.
  if (!isSchema(inputSchema.properties)) return unionSignature(inputSchema.anyOf ?? inputSchema.oneOf);
  const { full, required } = signatureFields(inputSchema, inputSchema.properties);
  if (full === '') return 'no arguments';
  return boundedSignature(full, required || 'no required arguments');
}

/** Required public search preview, including when there is no reliable short signature. */
export function discoveryInputSignature({ inputSchema }: { inputSchema: unknown }, _optional: Record<string, never> = {}): string {
  return inputSignature({ inputSchema }) ?? DESCRIBE;
}
