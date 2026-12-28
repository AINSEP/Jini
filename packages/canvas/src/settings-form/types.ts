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

/** How bound data is read. What each value means is the host's business. */
export interface SchemaBindingDetails {
  readonly refresh?: unknown;
  readonly selector?: string | undefined;
  readonly arguments?: Readonly<Record<string, unknown>> | undefined;
}

/** What a bound field shows. How the binding is stored is the port's business. */
export interface SchemaBinding extends SchemaBindingDetails {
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
  /** Replace a binding's details. Omit to leave refresh, selector and arguments uneditable. */
  readonly update?: (input: { readonly path: SchemaPath; readonly details: SchemaBindingDetails }) => void;
  /** An object schema for a bound field's details, for example the arguments its data takes. Omit for the plain three. */
  readonly detailsSchema?: (input: {
    readonly path: SchemaPath; readonly schema: JsonSchema; readonly binding: SchemaBinding;
  }) => JsonSchema | undefined;
}

export type SchemaForNode = (input: { readonly path: SchemaPath; readonly schema: JsonSchema; readonly value: unknown }) =>
  JsonSchema | undefined;
