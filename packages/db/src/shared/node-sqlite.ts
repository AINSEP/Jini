export class NodeSqliteUnavailableError extends Error {
  readonly code = 'NODE_SQLITE_UNAVAILABLE';

  constructor() {
    const node = typeof process === 'undefined' ? undefined : process.versions?.node;
    super(`SQLite could not start. ${node === undefined ? 'This runtime' : `Node ${node}`} has no built-in node:sqlite. Use Node 22.13 or later, or pass an open function for a driver such as better-sqlite3.`);
    this.name = 'NodeSqliteUnavailableError';
  }
}

export function loadNodeSqlite() {
  // An import of the SQLite entry or a call with an injected opener must not load the builtin.
  const sqlite = typeof process === 'undefined' ? undefined : process.getBuiltinModule?.('node:sqlite');
  if (typeof sqlite?.DatabaseSync !== 'function') throw new NodeSqliteUnavailableError();
  return sqlite;
}
