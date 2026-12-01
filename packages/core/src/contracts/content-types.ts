/** Content-type vocabulary and pure display policy shared by authoring and public rendering. */



export type IndexableFieldKind = "text" | "integer" | "real" | "boolean" | "datetime" | "relation";


export type ContentTypeFieldKind = "text" | "integer" | "real" | "boolean" | "datetime" | "relation" | "json";


export interface ContentTypeFieldDef {
  name: string;
  kind: ContentTypeFieldKind;
  required: boolean;
  queryable: boolean;
}


export type ContentTypeStatus = "active" | "deprecated" | "tombstone";


/** Sample schema, expressed as the package's in-memory record shape (repo-agnostic). */
export interface ContentTypeRecord {
  workspaceId: string;
  key: string;
  label: string;
  fields: ContentTypeFieldDef[];
  status: ContentTypeStatus;
  version: number;
  tombstonedAt?: string | null;
  /**
   * The `fieldsJson.ext.<owner>` namespace every entry of this type is stored under. Absent means
   * `"site"`, so every type registered before this property existed keeps its envelope unchanged.
   * It belongs to the TYPE, not to whoever writes an entry: `entries/write-service.ts` reads it off
   * the owning type, so no caller can validate a payload under the wrong namespace and mint a row
   * the type's real reader can never parse (found 2026-09-19: the generic entries route passed no
   * owner and wrote `ext.site` rows into a widget-owned type). Set only by code that registers its
   * own type (`registerContentType`'s optional `owner`); the agent tool and HTTP surfaces never
   * pass it.
   */
  owner?: string;
}

/** Field kinds a card/list item may display by default. `relation` and `json` are excluded from
 * the default set (D-plan "relation/json never shown by default") — they still render when named
 * explicitly in an authored `fields` list, since that is a deliberate owner choice, not a default. */
export const COLLECTION_DISPLAYABLE_FIELD_KINDS: ReadonlySet<ContentTypeFieldKind> = new Set([
  "text",
  "integer",
  "real",
  "boolean",
  "datetime",
]);

/**
 * Converts a declared field name into a display label: splits on `_`/`-`/camelCase boundaries,
 * lowercases every word, and capitalizes only the first letter of the result (`"docs_page"` ->
 * `"Docs page"`). Matches this repo's existing field-name-to-label convention rather than
 * introducing a second one.
 *
 * @complexity O(n) in the field name's length.
 */
export function humanizeFieldName({ name }: { name: string }, _options = {}): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[_\-\s]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());

  const [first, ...rest] = words;
  if (first === undefined) {
    return "";
  }
  const capitalizedFirst = first.charAt(0).toUpperCase() + first.slice(1);
  return rest.length > 0 ? `${capitalizedFirst} ${rest.join(" ")}` : capitalizedFirst;
}
