/** Declarations are file data. Identifiers also serve as JSON keys, never as SQL syntax. */
export type RecordField =
  | { readonly type: 'id' | 'label' | 'boolean' | 'shortText' }
  | { readonly type: 'oneOf'; readonly values: readonly string[] }
  | { readonly type: 'number'; readonly unit: string };

export type RecordValue = string | number | boolean;

export interface RecordKind {
  readonly name: string;
  readonly title: string;
  readonly fields: Readonly<Record<string, RecordField>>;
  readonly latestBy?: string;
  readonly failedWhen?: { readonly field: string; readonly equals: RecordValue };
}

export interface RecordInput {
  readonly fields: Readonly<Record<string, RecordValue>>;
  readonly at?: number;
  readonly traceId?: string;
  readonly runId?: string;
  readonly testRunId?: string;
  readonly outcome?: 'succeeded' | 'failed' | 'cancelled';
  readonly durationMs?: number;
}

export interface DeclaredRecord {
  readonly id: string;
  readonly kind: string;
  readonly at: number;
  readonly app: string;
  readonly version: string | null;
  readonly launchId: string | null;
  readonly traceId: string | null;
  readonly runId: string | null;
  readonly testRunId: string | null;
  readonly outcome: RecordInput['outcome'] | null;
  readonly durationMs: number | null;
  readonly fields: Readonly<Record<string, RecordValue>>;
  readonly failed: boolean;
}

export interface DeclaredRecordQuery {
  readonly kind: string;
  readonly since?: number;
  readonly until?: number;
  readonly appVersion?: string;
  readonly recordId?: string;
  readonly limit?: number;
  readonly latest?: boolean;
  readonly outcome?: RecordInput['outcome'];
}

export interface RecordKindSummary {
  readonly declaration: RecordKind;
  readonly dropped: Readonly<Record<string, number>>;
}

const KEY = /^[a-z][a-zA-Z0-9_]{0,47}$/u;
const TOKEN = /^[\p{L}\p{N}][\p{L}\p{N}_.:@/-]*$/u;
const TITLE = /^[\p{L}\p{N}][\p{L}\p{N} _.()-]*$/u;

function token(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 96 && TOKEN.test(value);
}

function title(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && TITLE.test(value);
}

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function hasOnlyData(value: object, keys: readonly string[]): boolean {
  return Reflect.ownKeys(value).every(key => typeof key === 'string' &&
    keys.includes(key) && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
}

function only(value: unknown, keys: readonly string[]): boolean {
  return plain(value) && hasOnlyData(value, keys);
}

function validateChoices(field: Extract<RecordField, { type: 'oneOf' }>) {
  const { values } = field;
  if (!Array.isArray(values) || Object.getPrototypeOf(values) !== Array.prototype || values.length < 1 || values.length > 32) {
    throw new TypeError('oneOf needs 1 to 32 distinct label values.');
  }
  const indices = Array.from({ length: values.length }, (_, index) => String(index));
  // Inspect descriptors before reading options so a declaration cannot run a getter or iterator.
  if (!hasOnlyData(values, [...indices, 'length']) || !indices.every(index => token(values[Number(index)]))) {
    throw new TypeError('oneOf values must be plain label data.');
  }
  if (new Set(values).size !== values.length) throw new TypeError('oneOf values must be distinct.');
}

const FIELD_KEYS = new Map([
  ['id', ['type']], ['label', ['type']], ['boolean', ['type']], ['shortText', ['type']],
  ['oneOf', ['type', 'values']], ['number', ['type', 'unit']],
]);

function validateField(field: RecordField): void {
  if (!only(field, ['type', 'values', 'unit'])) throw new TypeError('Invalid declared record field data.');
  const keys = FIELD_KEYS.get(field.type);
  if (!keys || !hasOnlyData(field, keys)) throw new TypeError('Invalid declared record field type or options.');
  if (field.type === 'oneOf') validateChoices(field);
  if (field.type === 'number' && !title(field.unit)) throw new TypeError('A numeric field needs a unit.');
}

export function validRecordValue(field: RecordField, value: unknown): value is RecordValue {
  switch (field.type) {
    case 'id':
    case 'label': return token(value);
    case 'oneOf': return typeof value === 'string' && field.values.includes(value);
    case 'boolean': return typeof value === 'boolean';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'shortText': return typeof value === 'string';
  }
}

function validateFailure(kind: RecordKind) {
  const rule = kind.failedWhen;
  if (rule === undefined) return;
  if (!only(rule, ['field', 'equals']) || typeof rule.field !== 'string') {
    throw new TypeError('failedWhen must be a field and value.');
  }
  const field = Object.hasOwn(kind.fields, rule.field) ? kind.fields[rule.field] : undefined;
  // Failure matching is on structured fields; text can change during masking.
  if (!field || field.type === 'shortText' || !validRecordValue(field, rule.equals)) {
    throw new TypeError('failedWhen must match a declared structured field and value.');
  }
}

function validateFields(fields: RecordKind['fields']): void {
  if (!plain(fields)) throw new TypeError('Record fields must be a plain object.');
  const names = Object.keys(fields);
  if (names.length < 1 || names.length > 32 || !only(fields, names)) throw new TypeError('Declare 1 to 32 record fields.');
  for (const name of names) {
    if (!KEY.test(name)) throw new TypeError('Invalid declared record field name.');
    validateField(fields[name]!);
  }
}

/** Validates and snapshots a declaration. A host can pass the result straight to setup. */
export function defineRecordKind<T extends RecordKind>(kind: T): T {
  if (!only(kind, ['name', 'title', 'fields', 'latestBy', 'failedWhen']) || typeof kind.name !== 'string' || !KEY.test(kind.name) || !title(kind.title)) {
    throw new TypeError('A record kind needs a valid name and title.');
  }
  validateFields(kind.fields);
  if (kind.latestBy !== undefined && (typeof kind.latestBy !== 'string' || !Object.hasOwn(kind.fields, kind.latestBy) || kind.fields[kind.latestBy]?.type !== 'id')) {
    throw new TypeError('latestBy must name a declared id field.');
  }
  validateFailure(kind);
  return structuredClone(kind);
}
