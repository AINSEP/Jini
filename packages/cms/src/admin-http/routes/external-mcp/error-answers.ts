import type { ExternalMcpFieldError } from './shared.js';

/** The same invalid-field envelope for save, connect, poll and disconnect. */
export function invalidServerAnswer({ err }: { err: ExternalMcpFieldError }, _optional = {}) {
  return { status: 400, body: { error: err.message, code: 'INVALID_MCP_SERVER', details: { field: err.field } } };
}

/** Missing or rotated storage keys need an actionable refusal on every OAuth surface. */
export function secretStoreAnswer({ err }: { err: { message: string } }, _optional = {}) {
  return { status: 503, body: { error: err.message, code: 'SECRET_STORE_UNCONFIGURED' } };
}
