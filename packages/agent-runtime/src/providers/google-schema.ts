import type { ProviderToolDescriptor } from './tool-turn-types.js';
function inputSchemaOf({ descriptor }: { descriptor: ProviderToolDescriptor }): Record<string, unknown> {
  return descriptor.inputSchema && typeof descriptor.inputSchema === "object"
    ? (descriptor.inputSchema as Record<string, unknown>)
    : { type: "object", additionalProperties: false, required: [], properties: {} };
}

const GOOGLE_SUPPORTED_SCHEMA_KEYS: ReadonlySet<string> = new Set([
  "type",
  "format",
  "title",
  "description",
  "nullable",
  "default",
  "items",
  "minItems",
  "maxItems",
  "enum",
  "properties",
  "propertyOrdering",
  "required",
  "minProperties",
  "maxProperties",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "pattern",
  "example",
  "anyOf",
]);
const MAX_GOOGLE_REF_DEPTH = 4;
/** Carries the document root alongside `$defs`, for `$ref` pointers into other parts of the schema. */
const GOOGLE_SCHEMA_ROOT = Symbol("google schema root");
type GoogleDefs = Readonly<Record<string, unknown>> & { readonly [GOOGLE_SCHEMA_ROOT]?: unknown };
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function inferGoogleTypeFromLiteral(value: unknown): string {
  if (typeof value === "boolean")
    return "boolean";
  if (typeof value === "number")
    return Number.isInteger(value) ? "integer" : "number";
  return "string";
}
function collapseGoogleTypeArray(members: readonly unknown[]): {
  readonly type: string;
  readonly nullable: boolean;
} {
  const names = members.filter((member): member is string => typeof member === "string");
  const nullable = names.includes("null");
  const nonNull = names.filter((name) => name !== "null");
  return { type: nonNull[0] ?? "string", nullable };
}
function resolveGooglePointer(ref: string, root: unknown): unknown {
  if (!ref.startsWith("#/"))
    return undefined;
  return ref.slice(2).split("/").reduce<unknown>((node, raw) => {
    const segment = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    return typeof node === "object" && node !== null && Object.hasOwn(node, segment) ? (node as Record<string, unknown>)[segment] : undefined;
  }, root);
}
function resolveGoogleRef(ref: string, defs: GoogleDefs): unknown {
  const prefix = "#/$defs/";
  const named = ref.startsWith(prefix) ? defs[ref.slice(prefix.length)] : undefined;
  return named ?? resolveGooglePointer(ref, defs[GOOGLE_SCHEMA_ROOT]) ?? { type: "object" };
}
/** A schema with its `allOf` folded in, and the `$ref` hops its own children may still follow. */
interface FlatGoogleSchema {
  readonly schema: Record<string, unknown>;
  readonly remainingRefDepth: number;
}
/** Gemini has no `allOf`. Folds its members into the outer schema so their fields are not dropped;
 * the outer schema's own keywords win, and `properties` and `required` are combined. Hops spent
 * inlining a `$ref` member are spent for the children too, so a type that contains itself through
 * `allOf` stops expanding. */
function mergeGoogleAllOf(schema: Record<string, unknown>, defs: GoogleDefs, remainingRefDepth: number): FlatGoogleSchema {
  const { allOf, ...outer } = schema;
  if (!Array.isArray(allOf))
    return { schema, remainingRefDepth };
  return allOf.filter(isRecord).reduce<FlatGoogleSchema>((merged, member) => {
    const inlined = inlineGoogleMember(member, defs, remainingRefDepth);
    return mergeGoogleFlat(merged, inlined);
  }, { schema: outer, remainingRefDepth });
}
function mergeGoogleFlat(outer: FlatGoogleSchema, member: FlatGoogleSchema): FlatGoogleSchema {
  return { schema: mergeGoogleMember(outer.schema, member.schema), remainingRefDepth: Math.min(outer.remainingRefDepth, member.remainingRefDepth) };
}
/** One `allOf` member: its own keywords over its `$ref` target, which may itself be an alias. */
function inlineGoogleMember(member: Record<string, unknown>, defs: GoogleDefs, remainingRefDepth: number): FlatGoogleSchema {
  const { $ref, ...siblings } = member;
  // Nested inline members spend the same depth budget as the original merge.
  const own = remainingRefDepth > 1 && Array.isArray(siblings.allOf)
    ? mergeGoogleAllOf(siblings, defs, remainingRefDepth - 1)
    : { schema: siblings, remainingRefDepth };
  if (typeof $ref !== "string")
    return own;
  const resolved = resolveGoogleRef($ref, defs);
  if (remainingRefDepth <= 0)
    return mergeGoogleFlat(own, { schema: terminalGoogleRefStub(resolved), remainingRefDepth: 0 });
  return isRecord(resolved) ? mergeGoogleFlat(own, inlineGoogleMember(resolved, defs, remainingRefDepth - 1)) : own;
}
function mergeGoogleMember(outer: Record<string, unknown>, member: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...member, ...outer };
  if (isRecord(outer.properties) && isRecord(member.properties))
    merged.properties = mergeGoogleProperties(outer.properties, member.properties);
  if (Array.isArray(outer.required) && Array.isArray(member.required))
    merged.required = [...new Set([...outer.required, ...member.required])];
  return merged;
}
/** A property both sides declare keeps both sets of constraints, the outer one winning. */
function mergeGoogleProperties(outer: Record<string, unknown>, member: Record<string, unknown>): Record<string, unknown> {
  const properties: Record<string, unknown> = { ...member, ...outer };
  for (const [name, schema] of Object.entries(outer)) {
    if (Object.hasOwn(member, name)) properties[name] = { allOf: [schema, member[name]] };
  }
  return properties;
}
function terminalGoogleRefStub(resolved: unknown): Record<string, unknown> {
  const type = isRecord(resolved) && typeof resolved.type === "string" ? resolved.type : "object";
  const originalDescription = isRecord(resolved) && typeof resolved.description === "string" ? `${resolved.description} ` : "";
  return { type, description: `${originalDescription}(further nesting simplified for Gemini compatibility)` };
}
function enforceGoogleSchemaShape(node: Record<string, unknown>): Record<string, unknown> {
  const usesAnyOf = Array.isArray(node.anyOf) && node.anyOf.length > 0;
  if (!usesAnyOf && typeof node.type !== "string")
    node.type = "object";
  if (node.type === "array" && !isRecord(node.items)) {
    node.items = { type: "string", description: "Contents simplified for Gemini compatibility." };
  }
  // Gemini 400s the whole request on array keywords outside an array, which a collapsed union leaves behind.
  if (typeof node.type === "string" && node.type !== "array") {
    delete node.items;
    delete node.minItems;
    delete node.maxItems;
  }
  return node;
}
function isGoogleTypeArrayKey(key: string, value: unknown): boolean {
  return key === "type" && Array.isArray(value);
}
function isGoogleNullableEnumKey(key: string, value: unknown): boolean {
  return key === "enum" && Array.isArray(value) && value.includes(null);
}
function applyGoogleSchemaEnum(result: Record<string, unknown>, value: readonly unknown[]): void {
  result.enum = value.filter((member) => member !== null);
}
function isGooglePropertiesKey(key: string, value: unknown): boolean {
  return key === "properties" && isRecord(value);
}
function isGoogleSchemaPositionKey(key: string): boolean {
  return key === "items" || key === "anyOf";
}
function sanitizeGoogleSchemaValuePositionValue(value: unknown, defs: Readonly<Record<string, unknown>>, remainingRefDepth: number): unknown {
  return Array.isArray(value)
    ? value.map((member) => sanitizeGoogleSubschema(member, defs, remainingRefDepth))
    : sanitizeGoogleSubschema(value, defs, remainingRefDepth);
}
function applyGoogleSchemaEntry({ build, key, value, localDefs, remainingRefDepth }: { build: GoogleSchemaBuildResult; key: string; value: unknown; localDefs: Readonly<Record<string, unknown>>; remainingRefDepth: number }, _options = {}): void {
  const { result } = build;
  if (key === "const") {
    result.enum = [value];
    build.hasConst = true;
    build.constValue = value;
    return;
  }
  if (isGoogleTypeArrayKey(key, value)) {
    const collapsed = collapseGoogleTypeArray(value as readonly unknown[]);
    result.type = collapsed.type;
    if (collapsed.nullable) build.inferredNullable = true;
    return;
  }
  if (isGoogleNullableEnumKey(key, value)) {
    applyGoogleSchemaEnum(result, value as readonly unknown[]);
    return;
  }
  if (!GOOGLE_SUPPORTED_SCHEMA_KEYS.has(key))
    return;
  if (isGooglePropertiesKey(key, value)) {
    result.properties = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, propSchema]) => [name, sanitizeGoogleSubschema(propSchema, localDefs, remainingRefDepth)]));
    return;
  }
  if (isGoogleSchemaPositionKey(key)) {
    result[key] = sanitizeGoogleSchemaValuePositionValue(value, localDefs, remainingRefDepth);
    return;
  }
  result[key] = sanitizeGoogleSchemaValue(value, localDefs, remainingRefDepth);
}
function mergeGoogleOneOf(schema: Record<string, unknown>, result: Record<string, unknown>, defs: Readonly<Record<string, unknown>>, remainingRefDepth: number): unknown[] | undefined {
  if (!Array.isArray(schema.oneOf))
    return undefined;
  const merged = [...(Array.isArray(result.anyOf) ? result.anyOf : []), ...schema.oneOf];
  return merged.map((member) => sanitizeGoogleSubschema(member, defs, remainingRefDepth));
}
interface GoogleSchemaBuildResult {
  readonly result: Record<string, unknown>;
  hasConst: boolean;
  constValue: unknown;
  inferredNullable: boolean;
}
function buildGoogleSchemaResult({ schema, localDefs, remainingRefDepth }: { schema: Record<string, unknown>; localDefs: Readonly<Record<string, unknown>>; remainingRefDepth: number }, _options = {}): GoogleSchemaBuildResult {
  // One local accumulator preserves entry order without allocating an effect for every key.
  const build: GoogleSchemaBuildResult = { result: {}, hasConst: false, constValue: undefined, inferredNullable: false };
  for (const [key, value] of Object.entries(schema)) {
    applyGoogleSchemaEntry({ build, key, value, localDefs, remainingRefDepth });
  }
  const mergedOneOf = mergeGoogleOneOf(schema, build.result, localDefs, remainingRefDepth);
  if (mergedOneOf)
    build.result.anyOf = mergedOneOf;
  return build;
}
function sanitizeGoogleSchemaValueRef(ref: string, localDefs: Readonly<Record<string, unknown>>, remainingRefDepth: number): unknown {
  const resolved = resolveGoogleRef(ref, localDefs);
  if (remainingRefDepth <= 0)
    return enforceGoogleSchemaShape(terminalGoogleRefStub(resolved));
  return sanitizeGoogleSchemaValue(resolved, localDefs, remainingRefDepth - 1);
}
function hasGoogleNumericEnumValues(schema: Record<string, unknown>): boolean {
  return Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.every((member) => typeof member === "number");
}
function applyGoogleNumericEnumStringification(schema: Record<string, unknown>, result: Record<string, unknown>): void {
  if (!hasGoogleNumericEnumValues(schema))
    return;
  result.enum = (schema.enum as unknown[]).map((member) => String(member));
  result.type = "string";
}
/** Gemini accepts string enums only. Keep native scalar types and describe unsupported literal
 * constraints; the original host schema still validates the returned input.
 * @complexity O(e) time and space for the existing enum's e serialized values. */
function applyGoogleLiteralGuidance(result: Record<string, unknown>): void {
  const values = result.enum;
  if (!Array.isArray(values) || values.every(member => typeof member === "string")) return;
  const description = typeof result.description === "string" ? `${result.description} ` : "";
  result.description = `${description}Allowed values: ${values.map(member => JSON.stringify(member)).join(", ")}.`;
  delete result.enum;
}

function applyGoogleConstTypeInference(result: Record<string, unknown>, hasConst: boolean, constValue: unknown): void {
  if (!hasConst || result.type !== undefined)
    return;
  result.type = inferGoogleTypeFromLiteral(constValue);
}
function sanitizeGoogleSchemaValue(schema: unknown, defs: Readonly<Record<string, unknown>> = {}, remainingRefDepth: number = MAX_GOOGLE_REF_DEPTH): unknown {
  if (Array.isArray(schema))
    return schema.map((entry) => sanitizeGoogleSchemaValue(entry, defs, remainingRefDepth));
  if (!isRecord(schema))
    return schema;
  const localDefs = isRecord(schema.$defs) ? { ...defs, ...schema.$defs } : defs;
  if (typeof schema.$ref === "string")
    return sanitizeGoogleSchemaValueRef(schema.$ref, localDefs, remainingRefDepth);
  const { schema: flat, remainingRefDepth: childRefDepth } = mergeGoogleAllOf(schema, localDefs, remainingRefDepth);
  const { result, hasConst, constValue, inferredNullable } = buildGoogleSchemaResult({ schema: flat, localDefs, remainingRefDepth: childRefDepth });
  if (inferredNullable)
    result.nullable = true;
  applyGoogleConstTypeInference(result, hasConst, constValue);
  applyGoogleNumericEnumStringification(flat, result);
  applyGoogleLiteralGuidance(result);
  return result;
}
function sanitizeGoogleSubschema(value: unknown, defs: Readonly<Record<string, unknown>>, depth: number): unknown {
  const sanitized = sanitizeGoogleSchemaValue(value, defs, depth);
  return isRecord(sanitized) ? enforceGoogleSchemaShape(sanitized) : sanitized;
}

/** The segment that stands for "every array element" in a numeric enum path. */
const GOOGLE_ARRAY_SEGMENT = "[]";
function isGoogleNumericEnumSchema(schema: Record<string, unknown>): boolean {
  return schema.type !== "string" && hasGoogleNumericEnumValues(schema);
}
type GoogleChildSchema = readonly [segment: string | undefined, schema: unknown];
function googleChildSchemas(schema: Record<string, unknown>): readonly GoogleChildSchema[] {
  const properties: GoogleChildSchema[] = isRecord(schema.properties) ? Object.entries(schema.properties) : [];
  const items: GoogleChildSchema[] = [schema.items].flat().map((item) => [GOOGLE_ARRAY_SEGMENT, item] as const);
  const branches: GoogleChildSchema[] = [schema.anyOf, schema.oneOf, schema.allOf]
    .flatMap((members) => (Array.isArray(members) ? members : []))
    .map((member) => [undefined, member] as const);
  return [...properties, ...items, ...branches];
}
/** Follows the same shapes the projection rewrites, including `$ref`, with the same hop limit. */
function findNumericEnumPathsValue({ schema, prefix, defs, remainingRefDepth }: { schema: unknown; prefix: readonly string[]; defs: GoogleDefs; remainingRefDepth: number }, _options = {}): string[] {
  if (!isRecord(schema))
    return [];
  const localDefs = isRecord(schema.$defs) ? { ...defs, ...schema.$defs } : defs;
  if (typeof schema.$ref === "string") {
    if (remainingRefDepth <= 0) return [];
    return findNumericEnumPathsValue({ schema: resolveGoogleRef(schema.$ref, localDefs), prefix, defs: localDefs, remainingRefDepth: remainingRefDepth - 1 });
  }
  const own = isGoogleNumericEnumSchema(schema) ? [prefix.join(".")] : [];
  return [...own, ...googleChildSchemas(schema).flatMap(([segment, child]) => findNumericEnumPathsValue({
    schema: child, prefix: segment === undefined ? prefix : [...prefix, segment], defs: localDefs, remainingRefDepth,
  }))];
}
function coerceNumericEnumString(value: unknown): unknown {
  return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Number(value)) ? Number(value) : value;
}
/** Walks `segments` and coerces the leaf in one pass, copying only the records on a changed path so
 * the incoming argument is never mutated. A hop through a non-record leaves the input as-is. The
 * earlier separate read/write walkers carried guards for "no segments" and "intermediate is not a
 * record" on the write side that the read side had already ruled out (`String#split` always yields
 * at least one segment, and a write only followed a read that reached a string leaf). */
function coerceAtGooglePath(node: unknown, segments: readonly string[]): unknown {
  if (segments.length === 0)
    return coerceNumericEnumString(node);
  if (segments[0] === GOOGLE_ARRAY_SEGMENT)
    return coerceAtGoogleElements(node, segments.slice(1));
  if (!isRecord(node))
    return node;
  const [head, ...rest] = segments as readonly [string, ...string[]];
  const child = node[head];
  const coerced = coerceAtGooglePath(child, rest);
  return coerced === child ? node : { ...node, [head]: coerced };
}

function coerceAtGoogleElements(node: unknown, segments: readonly string[]): unknown {
  if (!Array.isArray(node))
    return node;
  const elements = node.map((element) => coerceAtGooglePath(element, segments));
  return elements.every((element, index) => element === node[index]) ? node : elements;
}

/** Converts JSON Schema into Gemini's restricted schema dialect. Unsupported constraints are guidance only; hosts must still validate tool input. Reference expansion defaults to four hops. Time and space are proportional to the expanded schema tree; this bound limits reference hops, not ordinary object nesting. */
export function sanitizeGoogleSchema({ schema }: { schema: unknown }, { defs = {}, maxRefDepth = MAX_GOOGLE_REF_DEPTH }: { defs?: Readonly<Record<string, unknown>>; maxRefDepth?: number } = {}): unknown {
  return sanitizeGoogleSchemaValue(schema, { ...defs, [GOOGLE_SCHEMA_ROOT]: schema }, maxRefDepth);
}
/** Produces the schema actually placed on a Gemini function declaration, including required node types and array items. */
export function googleParametersOf({ descriptor }: { descriptor: ProviderToolDescriptor }, { maxRefDepth = MAX_GOOGLE_REF_DEPTH }: { maxRefDepth?: number } = {}): Record<string, unknown> {
  const schema = inputSchemaOf({ descriptor });
  return enforceGoogleSchemaShape(sanitizeGoogleSchemaValue(schema, { [GOOGLE_SCHEMA_ROOT]: schema }, maxRefDepth) as Record<string, unknown>);
}
/** Finds numeric enum fields through object properties, array items (`[]`), unions and local references.
 * Original traversal contract before nested shapes were supported:
 * Finds numeric enum fields through object properties. Array, union and reference traversal are outside this conversion's current scope.
 */
export function findNumericEnumPaths({ schema }: { schema: unknown }, { prefix = [] }: { prefix?: readonly string[] } = {}): string[] {
  return [...new Set(findNumericEnumPathsValue({ schema, prefix, defs: { [GOOGLE_SCHEMA_ROOT]: schema }, remainingRefDepth: MAX_GOOGLE_REF_DEPTH }))];
}
/** Reverses Gemini's numeric enum stringification without mutating the incoming tool argument. Paths use dot-separated property names, with `[]` for array elements. */
export function coerceNumericEnumStringsToNumbers({ input, paths }: { input: unknown; paths: readonly string[] }, _optional: Record<string, never> = {}): unknown {
  if (paths.length === 0 || !isRecord(input))
    return input;
  let result: unknown = input;
  for (const path of paths) {
    result = coerceAtGooglePath(result, path.split("."));
  }
  return result;
}
