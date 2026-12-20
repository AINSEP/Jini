import type { ToolMetadata } from '@jini-ai/core';
import { isNonArrayRecord } from '@jini-ai/core/records';

/** Select only plugin-authored discovery fields, independently of the host approval policy. */
export function readToolSearchMetadata(value: unknown): Pick<ToolMetadata, 'title' | 'search'> | undefined {
  // Plugin-authored metadata can describe the tool, but cannot set host approval or authorization.
  const candidate = { value };
  if (!isNonArrayRecord(candidate)) return undefined;
  const search = { value: candidate.value.search };
  if (!isNonArrayRecord(search)) return undefined;
  const { title } = candidate.value;
  const { keywords, queries } = search.value;
  // Older manifests can omit discovery metadata entirely.
  if (typeof title !== 'string' || typeof keywords !== 'string' || !Array.isArray(queries)) return undefined;
  return { title, search: { keywords, queries: queries.filter((query): query is string => typeof query === 'string') } };
}
