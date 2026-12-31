/**
 * @module provider-tool-schema
 *
 * Makes any tool schema safe to send to a model provider. Anthropic and OpenAI reject a whole
 * request (HTTP 400) when one tool's root schema is not a plain object, and Gemini ignores union
 * branches beside root properties, so the root always gets `type: 'object'` and never `oneOf`,
 * `anyOf`, `allOf`, `enum`, `const`, `not` or `$ref`. A rule that cannot be kept becomes one short
 * sentence for the tool's description. Validation with the original schema stays with the host.
 */
import { isRecord, resolvePointer, shapeOf, unionMembers, type JsonRecord, type MergeContext, type ObjectShape } from './provider-tool-schema-merge.js';

export interface ProviderSafeToolSchema {
  /** The input object itself when it already had a safe root. */
  readonly schema: JsonRecord;
  /** The rule the root can no longer express, to append to the tool's description. */
  readonly note?: string;
}

const FORBIDDEN_ROOT_KEYS = ['oneOf', 'anyOf', 'allOf', 'enum', 'const', 'not', '$ref'] as const;
const REMOVED_POINTER = /^#\/(?:oneOf|anyOf|allOf|not|enum|const|\$ref)(?:\/|$)/;
const MAX_NOTE_LENGTH = 400;
const MAX_INLINE_DEPTH = 16;

/** Gemini also spells the type `OBJECT`, which is as safe as `object`. */
function isSafeRoot(schema: JsonRecord): boolean {
  return typeof schema.type === 'string' && schema.type.toLowerCase() === 'object' && FORBIDDEN_ROOT_KEYS.every(key => !Object.hasOwn(schema, key));
}

/** A pointer into a keyword that is about to be removed would dangle, so its target is copied in. */
function inlineRemovedPointers(value: unknown, root: JsonRecord, depth: number): unknown {
  if (Array.isArray(value)) return value.map(member => inlineRemovedPointers(member, root, depth));
  if (!isRecord(value)) return value;
  if (typeof value.$ref === 'string' && REMOVED_POINTER.test(value.$ref)) {
    return depth >= MAX_INLINE_DEPTH ? {} : inlineRemovedPointers(resolvePointer({ ref: value.$ref, root }) ?? {}, root, depth + 1);
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, inlineRemovedPointers(child, root, depth)]));
}

function mergedRoot(schema: JsonRecord, shape: ObjectShape): JsonRecord {
  const dropped: ReadonlySet<string> = new Set([...FORBIDDEN_ROOT_KEYS, 'type', 'properties', 'required', 'additionalProperties']);
  const kept = Object.fromEntries(Object.entries(schema).filter(([key]) => !dropped.has(key)));
  const open = schema.additionalProperties;
  const additional = open === undefined && shape.closed ? false : open;
  return inlineRemovedPointers({
    ...kept,
    type: 'object',
    properties: Object.fromEntries(shape.properties),
    ...(shape.required.size > 0 ? { required: [...shape.required] } : {}),
    ...(additional !== undefined ? { additionalProperties: additional } : {}),
  }, schema, 0) as JsonRecord;
}

/** A property every alternative pins to one value, which names the alternative. */
function discriminator(shapes: readonly ObjectShape[]): string | undefined {
  return [...shapes[0]!.properties.keys()].find(name => {
    const values = shapes.map(shape => literalOf(shape.properties.get(name)));
    return values.every(value => value !== undefined) && new Set(values).size === values.length;
  });
}

function literalOf(definition: unknown): string | undefined {
  if (!isRecord(definition)) return undefined;
  if (typeof definition.const === 'string') return definition.const;
  return Array.isArray(definition.enum) && definition.enum.length === 1 ? String(definition.enum[0]) : undefined;
}

function alternativesText(choices: readonly (readonly string[])[], lead: string): string {
  const names = choices.map(choice => (choice.length === 1 ? choice[0]! : `(${choice.join(' and ')})`));
  return `${lead}: ${[...new Set(names)].join(', ')}.`;
}

function discriminatedText(name: string, shapes: readonly ObjectShape[], extras: readonly (readonly string[])[]): string | undefined {
  const parts = shapes.flatMap((shape, index) => {
    const wanted = extras[index]!.filter(key => key !== name);
    return wanted.length > 0 ? [`for ${name}=${literalOf(shape.properties.get(name))} also give ${wanted.join(', ')}`] : [];
  });
  if (parts.length === 0) return undefined;
  const text = parts.join('; ');
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

function unionNote(node: JsonRecord, key: 'anyOf' | 'oneOf', common: ObjectShape, context: MergeContext): string | undefined {
  const shapes = unionMembers(node, key).map(member => shapeOf(member, context));
  if (shapes.length === 0) return undefined;
  const extras = shapes.map(shape => [...shape.required].filter(name => !common.required.has(name)));
  const name = discriminator(shapes);
  if (name !== undefined) return discriminatedText(name, shapes, extras);
  if (extras.some(choice => choice.length === 0)) return undefined;
  return alternativesText(extras, key === 'oneOf' ? 'Give exactly one of' : 'Give one of');
}

/** `not: {required}` and `not: {anyOf: [{required}]}` are the usual "not together" spellings. */
function exclusionNote(not: unknown): string | undefined {
  if (not === undefined) return undefined;
  const members = isRecord(not) && Array.isArray(not.anyOf) ? not.anyOf : [not];
  const groups = members.map(member => (isRecord(member) && Array.isArray(member.required) ? member.required.map(String) : []));
  if (groups.some(group => group.length === 0)) return 'Some argument combinations are rejected.';
  return groups.map(group => (group.length === 1 ? `Do not give ${group[0]}.` : `Do not give ${group.join(' and ')} together.`)).join(' ');
}

function literalNote(schema: JsonRecord): string | undefined {
  const allowed = Object.hasOwn(schema, 'const') ? [schema.const] : schema.enum;
  return Array.isArray(allowed) ? `The arguments must be one of: ${allowed.map(value => JSON.stringify(value)).join(', ')}.` : undefined;
}

/** Union rules of the root, its `$ref` target and each `allOf` member. */
function ruleNotes(node: unknown, common: ObjectShape, context: MergeContext): (string | undefined)[] {
  if (!isRecord(node) || context.seen.has(node) || context.depth > MAX_INLINE_DEPTH) return [];
  const child = { root: context.root, seen: new Set([...context.seen, node]), depth: context.depth + 1 };
  const parts = [...(Array.isArray(node.allOf) ? node.allOf : []), resolvePointer({ ref: node.$ref, root: context.root })];
  return [
    unionNote(node, 'anyOf', common, child),
    unionNote(node, 'oneOf', common, child),
    exclusionNote(node.not),
    ...parts.flatMap(part => ruleNotes(part, common, child)),
  ];
}

function boundedNote(notes: readonly (string | undefined)[]): string | undefined {
  const text = [...new Set(notes.filter((note): note is string => note !== undefined))].join(' ');
  if (text.length === 0) return undefined;
  return text.length > MAX_NOTE_LENGTH ? `${text.slice(0, MAX_NOTE_LENGTH - 1)}…` : text;
}

/** Cost is linear in the schema for ordinary tools; expansion stops at cycles and depth limits. */
export function providerSafeToolSchema({ schema: input }: { schema: unknown }): ProviderSafeToolSchema {
  if (!isRecord(input)) return { schema: { type: 'object', properties: {} } };
  if (isSafeRoot(input)) return { schema: input };
  const context: MergeContext = { root: input, seen: new Set(), depth: 0 };
  const shape = shapeOf(input, context);
  const note = boundedNote([...ruleNotes(input, shape, context), literalNote(input)]);
  return { schema: mergedRoot(input, shape), ...(note !== undefined ? { note } : {}) };
}

export function withSchemaNote(description: string | undefined, note: string | undefined): string | undefined {
  if (note === undefined) return description;
  return description ? `${description}\n${note}` : note;
}

function safeDefinition(tool: unknown, key: 'input_schema' | 'parameters'): unknown {
  if (!isRecord(tool) || !Object.hasOwn(tool, key)) return tool;
  const { schema, note } = providerSafeToolSchema({ schema: tool[key] });
  if (schema === tool[key]) return tool;
  const description = withSchemaNote(typeof tool.description === 'string' ? tool.description : undefined, note);
  return { ...tool, [key]: schema, ...(description !== undefined ? { description } : {}) };
}

function safeOpenAiTool(tool: unknown): unknown {
  if (!isRecord(tool) || !isRecord(tool.function)) return tool;
  const definition = safeDefinition(tool.function, 'parameters');
  return definition === tool.function ? tool : { ...tool, function: definition };
}

function safeGoogleToolGroup(group: unknown): unknown {
  if (!isRecord(group) || !Array.isArray(group.functionDeclarations)) return group;
  return { ...group, functionDeclarations: group.functionDeclarations.map(declaration => safeDefinition(declaration, 'parameters')) };
}

const SAFE_WIRE_TOOL = {
  anthropic: (tool: unknown) => safeDefinition(tool, 'input_schema'),
  openai: safeOpenAiTool,
  google: safeGoogleToolGroup,
} as const;

/**
 * Applies {@link providerSafeToolSchema} to tools already in a provider's wire shape, so a caller
 * that builds its own definitions cannot break the whole request either. `openai` also covers
 * Azure, Ollama and other chat-completions endpoints. Safe definitions pass through unchanged.
 */
export function withSafeToolRoots<T>({ protocol, tools }: { protocol: keyof typeof SAFE_WIRE_TOOL; tools: T }): T {
  return (Array.isArray(tools) ? tools.map(SAFE_WIRE_TOOL[protocol]) : tools) as T;
}
