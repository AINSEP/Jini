/** @file The database answers the store needs beyond its kernel; `@jini-ai/db` has each of them. */

export interface CommerceDatabasePort {
  tableExists: (required: { table: string }) => Promise<boolean>;
  /** Connections in the kernel's pool, or undefined when that is not known. */
  sessionPoolMax: () => number | undefined;
  /** Runs the callback under a PostgreSQL session lock. Asked only on the `node-postgres` transport. */
  withSessionLock: (required: { key: string; run: () => Promise<void> }) => Promise<{ acquired: boolean }>;
  /** Takes an owner lock file and returns its release, or null while another process holds it. */
  acquireLockFile: (required: { directory: string; fileName: string }) => (() => void) | null;
}
