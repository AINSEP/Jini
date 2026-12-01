/**
 * Swappable minimal document-store port: collections and record ids, not a query language. See index.ts for capability-provider ownership and adoption scope.
 *
 * Interfaces only: host implementations install no adapter dependencies. The non-production
 * `createInMemoryDbProvider` reference is confined to `@jini-ai/capability-providers/unsafe-reference`.
 * The unused concrete adapter was retired; see development/cut-log/w2-042.md.
 */

export interface DbRecord {
  readonly id: string;
  readonly [field: string]: unknown;
}

export interface DbQuery {
  /** Exact-match filter: every key/value pair must match on a candidate record. Omitted/empty means "all records". */
  readonly where?: Readonly<Record<string, unknown>>;
}

export interface DbProvider {
  /** Inserts a record into `collection`. Rejects if `record.id` already exists in that collection. */
  insert(collection: string, record: DbRecord): Promise<DbRecord>;
  /** Looks up a record by id, or `null` if unknown. */
  get(collection: string, id: string): Promise<DbRecord | null>;
  /** Shallow-merges `patch` into an existing record. Returns `null` if `id` is unknown (no upsert). */
  update(collection: string, id: string, patch: Readonly<Record<string, unknown>>): Promise<DbRecord | null>;
  /** Deletes a record by id. A no-op if it doesn't exist. */
  delete(collection: string, id: string): Promise<void>;
  /** Returns every record in `collection` matching `query.where` (all records when `query` is omitted). */
  query(collection: string, query?: DbQuery): Promise<DbRecord[]>;
}
