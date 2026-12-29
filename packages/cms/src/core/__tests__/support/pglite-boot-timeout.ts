/**
 * Why its own value: booting PGlite (WASM start, initdb, fixture DDL) takes seconds, and several times that on a loaded
 * CI shard under coverage, so Vitest's 5 s test and 10 s hook defaults fail runs where nothing is wrong.
 */
export const PGLITE_BOOT_TIMEOUT_MS = 30_000;
