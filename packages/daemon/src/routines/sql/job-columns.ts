import type { RoutineContextSelection, RoutineJobFields } from '../types.js';

type JobColumn = 'job' | 'limits' | 'delivery' | 'grants' | 'spend' | 'anchor';
const jsonColumns = ['job', 'limits', 'delivery', 'grants', 'spend', 'anchor'] as const;
export type StoredJobFields = Record<JobColumn, string | null> & { importIssue: string | null };

export function encodeRoutineContext(context: RoutineContextSelection, fields: RoutineJobFields): string {
  // The pinned sidecar schema already stores a JSON object for routine context.
  return JSON.stringify({ ...context, routineWarnings: fields.warnings, routineApprovalPending: fields.approvalPending });
}

export function decodeRoutineContext(value: string): { context: RoutineContextSelection } & Pick<RoutineJobFields, 'warnings' | 'approvalPending'> {
  const { routineWarnings: warnings, routineApprovalPending: approvalPending, ...context } = JSON.parse(value);
  // Old rows have neither scheduler metadata key.
  return { context, ...Object.fromEntries(Object.entries({ warnings, approvalPending }).filter(([, value]) => value !== undefined)) };
}

export function encodeJobFields(fields: RoutineJobFields): (string | null)[] {
  return [...jsonColumns.map((key) => fields[key] === undefined ? null : JSON.stringify(fields[key])), fields.importIssue ?? null];
}

export function decodeJobFields(stored: StoredJobFields): RoutineJobFields {
  const fields = Object.fromEntries(jsonColumns.flatMap((key) => {
    const value = stored[key];
    // Missing columns on pre-Phase 2 rows are omitted from existing HTTP payloads.
    return value === null ? [] : [[key, JSON.parse(value)]];
  }));
  return stored.importIssue === null ? fields : { ...fields, importIssue: stored.importIssue };
}

export function mergeJobFields(previous: RoutineJobFields, patch: RoutineJobFields): RoutineJobFields {
  return { ...previous, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) };
}
