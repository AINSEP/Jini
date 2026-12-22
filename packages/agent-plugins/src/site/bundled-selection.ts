/**
 * Validates a host's bundled-plugin selection file: which plugins it ships, which start enabled or
 * locked as "soon", and which ids are retired. Takes already parsed JSON and reads no files, so a
 * plain Node build script can import it.
 */

export type BundledSelectionErrorCode =
  | "BUNDLED_SELECTION_SCHEMA_VERSION"
  | "BUNDLED_SELECTION_WRONG_TYPE"
  | "BUNDLED_SELECTION_INVALID_ID"
  | "BUNDLED_SELECTION_DUPLICATE_ID"
  | "BUNDLED_SELECTION_ACTIVE_AND_RETIRED"
  | "BUNDLED_SELECTION_UNKNOWN_PLUGIN";

/** A rejected selection file. `row` is the path of the offending entry, such as `plugins[2]`. */
export class BundledSelectionError extends Error {
  readonly code: BundledSelectionErrorCode;
  readonly row: string;
  readonly field: string;
  constructor({ code, row, field, problem }: { code: BundledSelectionErrorCode; row: string; field: string; problem: string }) {
    super(`${code}: ${row}.${field} ${problem}`);
    this.name = "BundledSelectionError";
    this.code = code;
    this.row = row;
    this.field = field;
  }
}

export interface BundledPluginSelection {
  /** Only rows that name a package; the host ships the files of the others itself. */
  readonly packages: ReadonlyMap<string, string>;
  readonly enabledByDefault: ReadonlySet<string>;
  readonly soon: ReadonlySet<string>;
  /** Every retired id, including those with no successor. */
  readonly retired: ReadonlyMap<string, readonly string[]>;
  readonly answersAs: ReadonlyMap<string, string>;
}

// The same shape plugin activation accepts, repeated so this module imports nothing.
const PLUGIN_ID = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;

type Row = Readonly<Record<string, unknown>>;
interface Place { readonly row: string; readonly field: string }

function fail(code: BundledSelectionErrorCode, place: Place, problem: string): never {
  throw new BundledSelectionError({ code, ...place, problem });
}

function object(value: unknown, place: Place): Row {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("BUNDLED_SELECTION_WRONG_TYPE", place, "must be an object");
  return value as Row;
}

function list(value: unknown, place: Place): readonly unknown[] {
  if (!Array.isArray(value)) fail("BUNDLED_SELECTION_WRONG_TYPE", place, "must be an array");
  return value;
}

function text(value: unknown, place: Place): string {
  if (typeof value !== "string" || value === "") fail("BUNDLED_SELECTION_WRONG_TYPE", place, "must be a non-empty string");
  return value;
}

function flag(entry: Row, place: Place): boolean {
  const value = entry[place.field];
  if (value !== undefined && typeof value !== "boolean") fail("BUNDLED_SELECTION_WRONG_TYPE", place, "must be true or false");
  return value === true;
}

function note(entry: Row, row: string): void {
  if (entry.note !== undefined && typeof entry.note !== "string") fail("BUNDLED_SELECTION_WRONG_TYPE", { row, field: "note" }, "must be a string");
}

/** A row's own id, checked against the ids every earlier row already claimed. */
function ownId(entry: Row, row: string, seen: { has(id: string): boolean }): string {
  const place = { row, field: "id" };
  const id = entry.id;
  if (typeof id !== "string" || !PLUGIN_ID.test(id)) fail("BUNDLED_SELECTION_INVALID_ID", place, "must be a lower-case plugin id");
  if (seen.has(id)) fail("BUNDLED_SELECTION_DUPLICATE_ID", place, `repeats "${id}"`);
  return id;
}

/** An id that points at an active plugin row. */
function activeId(value: unknown, place: Place, active: ReadonlySet<string>): string {
  const id = text(value, place);
  if (!active.has(id)) fail("BUNDLED_SELECTION_UNKNOWN_PLUGIN", place, `names "${id}", which is not in "plugins"`);
  return id;
}

function readPlugins(rows: readonly unknown[]) {
  const ids = new Set<string>();
  const packages = new Map<string, string>();
  const enabledByDefault = new Set<string>();
  const soon = new Set<string>();
  rows.forEach((value, index) => {
    const row = `plugins[${index}]`;
    const entry = object(value, { row, field: "row" });
    const id = ownId(entry, row, ids);
    ids.add(id);
    if (entry.package !== undefined) packages.set(id, text(entry.package, { row, field: "package" }));
    if (flag(entry, { row, field: "enabledByDefault" })) enabledByDefault.add(id);
    if (flag(entry, { row, field: "soon" })) soon.add(id);
    note(entry, row);
  });
  return { ids, packages, enabledByDefault, soon };
}

function readRetired(rows: readonly unknown[], active: ReadonlySet<string>) {
  const retired = new Map<string, readonly string[]>();
  const answersAs = new Map<string, string>();
  rows.forEach((value, index) => {
    const row = `retired[${index}]`;
    const entry = object(value, { row, field: "row" });
    const id = ownId(entry, row, retired);
    if (active.has(id)) fail("BUNDLED_SELECTION_ACTIVE_AND_RETIRED", { row, field: "id" }, `"${id}" is also in "plugins"`);
    const successors = list(entry.successors, { row, field: "successors" });
    retired.set(id, successors.map((successor, at) => activeId(successor, { row, field: `successors[${at}]` }, active)));
    if (entry.answersAs !== undefined) answersAs.set(id, activeId(entry.answersAs, { row, field: "answersAs" }, active));
    note(entry, row);
  });
  return { retired, answersAs };
}

/**
 * Reads a parsed selection file, ignoring keys it does not know.
 * @throws {BundledSelectionError} naming the first offending row and field.
 * @complexity O(rows plus successors).
 * @example readBundledPluginSelection({ value: JSON.parse(source) }).enabledByDefault
 */
export function readBundledPluginSelection({ value }: { value: unknown }, _optional: Record<string, never> = {}): BundledPluginSelection {
  const file = object(value, { row: "file", field: "root" });
  if (file.schemaVersion !== 1) fail("BUNDLED_SELECTION_SCHEMA_VERSION", { row: "file", field: "schemaVersion" }, "must be 1");
  const { ids, ...plugins } = readPlugins(list(file.plugins, { row: "file", field: "plugins" }));
  const retiredRows = file.retired === undefined ? [] : list(file.retired, { row: "file", field: "retired" });
  return { ...plugins, ...readRetired(retiredRows, ids) };
}
