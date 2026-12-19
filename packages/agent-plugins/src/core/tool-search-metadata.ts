import type { ToolMetadata } from '@jini-ai/core';
import { isNonArrayRecord } from '@jini-ai/core/records';

/** Select only plugin-authored discovery fields, independently of the host approval policy. */
export function readToolSearchMetadata(value: unknown): Pick<ToolMetadata, 'title' | 'search'> | undefined {
  // Plugin-authored metadata can describe the tool, but cannot set host approval or authorization.
  if (!isNonArrayRecord({ value }) || !isNonArrayRecord({ value: value.search })) return undefined;
  const { title } = value;
  const { keywords, queries } = value.search;
  // Older manifests can omit discovery metadata entirely.
  if (typeof title !== 'string' || typeof keywords !== 'string' || !Array.isArray(queries)) return undefined;
  return { title, search: { keywords, queries: queries.filter((query): query is string => typeof query === 'string') } };
}
