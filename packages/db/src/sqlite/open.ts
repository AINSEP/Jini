/**
 * @file Opens a SQLite connection: connect, apply pragmas, hand back the raw driver handle.
 *
 * Deliberately ORM-free. An earlier version of this function took a Drizzle schema, ran Drizzle's
 * migrator, and returned a Drizzle handle — which made `drizzle-orm` a peer dependency of this
 * package and put an ORM's types on its public surface. Two things were wrong with that:
 *
 * 1. **It coupled every consumer of this package to one ORM.** A host using Kysely, raw SQL, or a
 *    future replacement for Drizzle could not use the connection helper at all, even though
 *    opening a file and setting pragmas has nothing to do with how you then query it.
 * 2. **It did not actually work across the package boundary.** Drizzle's classes carry
 *    `protected config` and `private shouldInlineParams`, so TypeScript compares them nominally.
 *    A consumer resolving a second physical copy of `drizzle-orm` (which a `file:`-linked checkout
 *    does, through the symlink's real path) cannot pass its own tables into a signature typed
 *    against this package's copy — measured at 604 errors across 34 files in one real host.
 *
 * So the ORM, the schema, and the migrations all stay with the host. What is genuinely reusable —
 * and what this package keeps — is the connection lifecycle: where the file is, which pragmas make
 * a single-file database viable under concurrent load, and the pre-open recovery seam.
 *
 * Migration running moved out with the ORM. A host wraps this handle in whatever it uses
 * (`drizzle(conn, { schema })`) and runs its own migrator; migrations are product schema, and this
 * package has no business knowing a host's tables.
 */
import type { SqliteClient, OpenSqliteConnectionOptions } from '@jini-ai/core/contracts/storage';
import { loadNodeSqlite, openConfiguredNodeSqlite, wrapNodeSqlite, type NodeSqliteConnection } from './node-sqlite.js';

/**
 * Applied when a caller passes no `pragmas`.
 *
 * Measured baseline (better-sqlite3 11.x opened with no pragmas at all): `foreign_keys=1`,
 * `busy_timeout=5000`, `journal_mode='delete'` for a file db and `'memory'` for `:memory:`.
 * So of the three below, **only `journal_mode = WAL` changes behaviour** — the other two restate a
 * default the driver already applies. They stay explicit because other drivers, including
 * node:sqlite, need not use the same baseline.
 *
 * - `journal_mode = WAL` — the load-bearing one. Readers stop blocking the writer, which is what
 *   makes a single-file database viable under a web server's concurrent request load.
 * - `foreign_keys = ON` — raw SQLite defaults this OFF for backwards compatibility and
 *   better-sqlite3 turns it back on. Restated so the guarantee survives a driver change rather
 *   than being silently inherited.
 * - `busy_timeout = 5000` — a second connection (a plugin's own handle, a migration runner) can
 *   transiently hold a write lock; retrying inside the driver beats surfacing SQLITE_BUSY to a
 *   request handler with no better recourse than to retry anyway.
 *
 * Consequence worth knowing when writing tests: with better-sqlite3, neither `foreign_keys` nor
 * `busy_timeout` can tell you whether this list ran, because both read the same value if it did
 * not. `journal_mode` on a file-backed database is the only usable probe on that driver.
 */
export const DEFAULT_PRAGMAS: readonly string[] = [
  'journal_mode = WAL',
  // A fourth pragma on top of the three described above, and like WAL it changes behaviour:
  // better-sqlite3 runs a WAL database at `synchronous = NORMAL`, where the last commits can be lost on
  // power loss or an OS crash. FULL syncs the log on every commit (about 0.3 ms per commit on a laptop
  // SSD, measured 2026-12). Pass `pragmas` with `synchronous = NORMAL` to trade that back for speed.
  'synchronous = FULL',
  'foreign_keys = ON',
  'busy_timeout = 5000',
];

type ConnectionOptions = Pick<OpenSqliteConnectionOptions, "recover" | "pragmas">;

/** Opens an owned node:sqlite handle. Throws NodeSqliteUnavailableError if the builtin is absent. */
export function openSqliteConnection(
  required: { readonly filePath: string; readonly open?: never },
  options?: ConnectionOptions,
): NodeSqliteConnection;

/**
 * Opens (or creates) a SQLite database and applies pragmas.
 *
 * Returns the exact handle supplied by the injected `open`, preserving its structural type.
 * Recovery runs before opening; pragma policy runs immediately afterwards. A pragma failure
 * closes the partially configured handle; successful calls transfer ownership to the caller.
 * @throws Any error from the recovery hook, opener, or pragma application.
 * @complexity O(p) calls for p pragmas; storage costs belong to the injected driver.
 */
export function openSqliteConnection<Connection extends SqliteClient>(
  required: Pick<OpenSqliteConnectionOptions<Connection>, "filePath" | "open">,
  options?: Pick<OpenSqliteConnectionOptions<Connection>, "recover" | "pragmas">,
): Connection;
export function openSqliteConnection(
  required: { readonly filePath: string; readonly open?: OpenSqliteConnectionOptions["open"] },
  options: ConnectionOptions = {},
): SqliteClient | NodeSqliteConnection {
  const { filePath } = required;
  if (required.open !== undefined) {
    options.recover?.({ filePath }, {});
    const connection = required.open({ filePath }, {});
    return configure(connection, options, (pragma) => connection.pragma(pragma));
  }

  loadNodeSqlite();
  options.recover?.({ filePath }, {});
  return wrapNodeSqlite(openConfiguredNodeSqlite(filePath, {}, options.pragmas ?? DEFAULT_PRAGMAS), filePath);
}

function configure<Connection extends { close(): unknown }>(
  connection: Connection,
  options: ConnectionOptions,
  applyPragma: (pragma: string) => unknown,
): Connection {
  try {
    for (const pragma of options.pragmas ?? DEFAULT_PRAGMAS) applyPragma(pragma);
    return connection;
  } catch (error) {
    // Preserve the setup failure even if cleanup also fails; the caller never received this handle.
    try { connection.close(); } catch { /* Best effort: the original setup failure remains actionable. */ }
    throw error;
  }
}
