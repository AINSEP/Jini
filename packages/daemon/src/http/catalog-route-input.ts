import {
  err,
  ok,
  validationError,
  type Result,
  type RouteInputContext,
} from '@jini-ai/core/contracts/server';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { MAX_STARTUP_TOOL_DESCRIPTOR_BATCH } from '@jini-ai/core/tool-exposure';

const MAX_SEARCH_LIMIT = 25;

export function parseCatalogBatchInput({ input }: { input: RouteInputContext }, _optional: Record<string, never> = {}): Result<{ ids: readonly string[] }> {
  const body = { value: input.body };
  const ids: unknown = isNonArrayRecord(body) ? body.value.ids : undefined;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_STARTUP_TOOL_DESCRIPTOR_BATCH) {
    return err({ error: validationError({ message: `ids must contain between 1 and ${MAX_STARTUP_TOOL_DESCRIPTOR_BATCH} tool IDs` }) });
  }
  if (!ids.every((id): id is string => typeof id === 'string' && id.length > 0)) {
    return err({ error: validationError({ message: 'each tool ID must be a non-empty string' }) });
  }
  return ok({ value: { ids: [...new Set(ids)] } });
}

export function parseCatalogSearchInput({ input, defaultLimit }: { input: RouteInputContext; defaultLimit: number }, _optional: Record<string, never> = {}): Result<{ query: string; limit: number }> {
  const rawQuery = input.query.q;
  if (typeof rawQuery !== 'string' || rawQuery.trim().length === 0) {
    return err({ error: validationError({ message: 'q (search query) is required and must be a non-empty string' }) });
  }
  const rawLimit = input.query.limit;
  // Tool and component discovery have different defaults, but share validation and the cap.
  if (rawLimit === undefined) return ok({ value: { query: rawQuery, limit: defaultLimit } });
  if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
    return err({ error: validationError({ message: 'limit must be a single positive-integer query-string value when provided' }) });
  }
  const parsed = Number(rawLimit);
  if (parsed < 1) return err({ error: validationError({ message: 'limit must be at least 1' }) });
  return ok({ value: { query: rawQuery, limit: Math.min(parsed, MAX_SEARCH_LIMIT) } });
}

export function parseCatalogDescribeInput({ input }: { input: RouteInputContext }, _optional: Record<string, never> = {}): Result<{ id: string }> {
  const id = input.params.id;
  if (typeof id !== 'string' || id.length === 0) {
    return err({ error: validationError({ message: 'id path segment is required' }) });
  }
  return ok({ value: { id } });
}
