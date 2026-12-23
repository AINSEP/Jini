import type { SchemaDataOption, SchemaPath } from '../settings-form/index.js';

/** Deeper data is still usable through a host's own choices. */
const MAX_DATA_DEPTH = 6;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getAt(value: unknown, path: SchemaPath): unknown {
  return path.reduce<unknown>((current, part) =>
    typeof current === 'object' && current !== null && Object.hasOwn(current, part)
      ? (current as Record<string | number, unknown>)[part] : undefined, value);
}

function setInList(list: readonly unknown[], index: number, value: unknown): unknown[] {
  const copy = [...list];
  if (value === undefined) copy.splice(index, 1);
  else copy[index] = value;
  return copy;
}

/** Copy `target` with the value at `path` replaced; `undefined` removes it without creating parents. */
export function setAt(target: unknown, path: SchemaPath, value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  const present = typeof target === 'object' && target !== null && Object.hasOwn(target, head);
  if (value === undefined && !present) return target;
  const next = rest.length ? setAt(getAt(target, [head]), rest, value) : value;
  if (Array.isArray(target)) return setInList(target, Number(head), next);
  const record = isRecord(target) ? target : {};
  const { [head]: _old, ...others } = record;
  return next === undefined ? others : { ...record, [head]: next };
}

export interface PropsEdit {
  readonly draft: Readonly<Record<string, unknown>>;
  /** What the person changed, keyed by the serialized path. */
  readonly touched: ReadonlyMap<string, SchemaPath>;
}

/** Rows have no identity to merge by, so a change inside a list keeps the person's whole list. */
function mergePath(path: SchemaPath): SchemaPath {
  const row = path.findIndex(part => typeof part === 'number');
  return row < 0 ? path : path.slice(0, row);
}

export function touch(edit: PropsEdit, draft: PropsEdit['draft'], path: SchemaPath): PropsEdit {
  const merged = mergePath(path);
  return { draft, touched: new Map(edit.touched).set(JSON.stringify(merged), merged) };
}

/** The latest saved props with only the person's changes laid over them. */
export function mergeTouched(latest: PropsEdit['draft'], { draft, touched }: PropsEdit): Record<string, unknown> {
  return [...touched.values()].reduce<unknown>((props, path) => setAt(props, path, getAt(draft, path)), latest) as Record<string, unknown>;
}

export function bindingAt(value: unknown): { readonly path: string } | null {
  return isRecord(value) && typeof value['path'] === 'string' && Object.keys(value).length === 1 ? { path: value['path'] } : null;
}

function isBindingSchema(schema: unknown): boolean {
  if (!isRecord(schema) || !isRecord(schema['properties'])) return false;
  const required = schema['required'];
  return Object.hasOwn(schema['properties'], 'path') && Array.isArray(required) && required.join() === 'path';
}

/** Whether the property's schema admits `{ path }`. */
export function acceptsBinding(schema: Readonly<Record<string, unknown>>): boolean {
  const branches = schema['anyOf'] ?? schema['oneOf'];
  return Array.isArray(branches) ? branches.some(isBindingSchema) : isBindingSchema(schema);
}

/** JSON Pointers into the page's own data, with the current value as the sample. */
export function dataModelOptions(model: unknown): readonly SchemaDataOption[] {
  const options: SchemaDataOption[] = [];
  const visit = (value: unknown, keys: readonly string[]): void => {
    if (!isRecord(value) || keys.length >= MAX_DATA_DEPTH) return;
    for (const [key, sample] of Object.entries(value)) {
      const next = [...keys, key];
      const path = `/${next.map(part => part.replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`;
      options.push({ label: next.join('.'), path, sample });
      visit(sample, next);
    }
  };
  visit(model, []);
  return options;
}
