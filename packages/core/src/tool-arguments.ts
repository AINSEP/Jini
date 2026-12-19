const OPTIONAL = Symbol('optional tool argument');

type Schema = Readonly<Record<string, unknown>> & { readonly description: string };
type Property = Schema & { readonly [OPTIONAL]?: true };
type Properties = Readonly<Record<string, Property>>;
type Text = { readonly minLength?: number; readonly maxLength?: number; readonly pattern?: string; readonly format?: string };
type Numeric = { readonly integer?: boolean; readonly minimum?: number; readonly maximum?: number };
type List = { readonly minItems?: number; readonly maxItems?: number; readonly uniqueItems?: boolean };

function described(description: string): string {
  if (!description.trim()) throw new Error('Tool argument description must not be empty');
  return description;
}

function objectSchema(
  { description, properties }: { readonly description: string; readonly properties: Properties },
  { additionalProperties = false }: { readonly additionalProperties?: boolean } = {},
) {
  const required = Object.keys(properties).filter(key => properties[key]?.[OPTIONAL] !== true);
  const schemas = Object.fromEntries(Object.entries(properties).map(([key, { [OPTIONAL]: _optional, ...schema }]) => [key, schema]));
  return { type: 'object', description: described(description), additionalProperties, properties: schemas, required };
}

/** Build described JSON Schema properties. Object members are required unless wrapped in optional. */
export const arg = {
  string({ description }: { readonly description: string }, constraints: Text = {}) {
    return { ...constraints, type: 'string', description: described(description) };
  },
  number({ description }: { readonly description: string }, { integer, ...bounds }: Numeric = {}) {
    return { ...bounds, type: integer ? 'integer' : 'number', description: described(description) };
  },
  boolean({ description }: { readonly description: string }) {
    return { type: 'boolean', description: described(description) };
  },
  enum<const Value extends string>({ description, values }: { readonly description: string; readonly values: readonly [Value, ...Value[]] }) {
    return { type: 'string', enum: [...values], description: described(description) };
  },
  array({ description, items }: { readonly description: string; readonly items: Schema }, constraints: List = {}) {
    return { ...constraints, type: 'array', items, description: described(description) };
  },
  object: objectSchema,
  optional<Argument extends Schema>(schema: Argument): Argument & { readonly [OPTIONAL]: true } {
    return { ...schema, [OPTIONAL]: true };
  },
};
