/** A JSON Schema object. Only the keywords the form draws or checks are read; the rest are ignored. */
export type JsonSchema = Readonly<Record<string, unknown>>;
export type SchemaPath = readonly (string | number)[];
export type SchemaValue = Readonly<Record<string, unknown>>;
export type SchemaTranslate = (text: string) => string;

export interface SchemaProblem {
  readonly path: SchemaPath;
  readonly message: string;
  readonly code?: string;
}

/** What a bound field shows. How the binding is stored is the port's business. */
export interface SchemaBinding {
  readonly path: string;
  readonly label?: string | undefined;
}

export interface SchemaDataOption {
  readonly label: string;
  readonly path: string;
  /** An example value the host already has. The form never fetches or runs anything to get one. */
  readonly sample?: unknown;
}

export interface SchemaBindingPort {
  readonly read: (input: { readonly path: SchemaPath }) => SchemaBinding | null;
  readonly list: (input: { readonly path: SchemaPath; readonly schema: JsonSchema }) =>
    readonly SchemaDataOption[] | Promise<readonly SchemaDataOption[]>;
  readonly write: (input: { readonly path: SchemaPath; readonly option: SchemaDataOption | null }) => void;
  /** Omit to offer data on every property. */
  readonly accepts?: (input: { readonly path: SchemaPath; readonly schema: JsonSchema }) => boolean;
}

export type SchemaForNode = (input: { readonly path: SchemaPath; readonly schema: JsonSchema; readonly value: unknown }) =>
  JsonSchema | undefined;
