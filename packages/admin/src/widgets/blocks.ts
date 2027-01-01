import { isAbortError } from '@jini-ai/core/text';
import type { AdminWidget, AdminWidgetWhereUsed, AdminWidgetWhereUsedReference } from './models.js';
import type { AdminWidgetsPort } from './ports.js';
import { widgetApiError } from './rules.js';

export function isReusableBlock(widget: AdminWidget) {
  return widget.widgetType === 'media' && widget.slug.startsWith('reusable-block-');
}

export function blockPort(api: AdminWidgetsPort): AdminWidgetsPort | undefined {
  return api.createBlock || api.separateBlock ? api : undefined;
}

/** A host version belongs to the page, never to the shared widget. Zero is a valid occurrence. */
export function separationTarget({ id, source }: { id: string; source: AdminWidgetWhereUsedReference }) {
  const { baseVersion, placementId, occurrence } = source;
  const hostEntryId = source.hostEntryId ?? source.sourceEntryId;
  if (!hostEntryId || typeof baseVersion !== 'number' || !Number.isInteger(baseVersion)) return null;
  const target = { id, hostEntryId, baseVersion };
  if (placementId) return { ...target, placementId };
  if (typeof occurrence === 'number' && Number.isInteger(occurrence) && occurrence >= 0) return { ...target, occurrence };
  return null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function conflictReferences(body?: Record<string, unknown>): unknown {
  const details = record(body?.details) ?? body;
  const raw = details?.whereUsed ?? details?.uses ?? details?.references;
  return record(raw)?.references ?? raw;
}

function conflictUses(body?: Record<string, unknown>): AdminWidgetWhereUsed | undefined {
  const references = conflictReferences(body);
  if (!Array.isArray(references) || !references.length) return;
  if (references.every(ref => typeof ref?.sourceEntryId === 'string')) {
    return { count: references.length, references };
  }
}

/** Some Trash transports only expose the status. Resolve the page list through the same read
 * used by the editor in that case, without presenting untrusted server messages as UI copy. */
export async function blockConflict({ api, widget, error, signal }: {
  api: AdminWidgetsPort; widget: AdminWidget; error: unknown; signal: AbortSignal;
}): Promise<{ uses?: AdminWidgetWhereUsed } | null> {
  const failure = widgetApiError({ error });
  if (failure?.status !== 409 || !blockPort(api) || !isReusableBlock(widget)) return null;
  const uses = conflictUses(failure.body);
  if (uses) return { uses };
  try {
    const { whereUsed } = await api.getWidget({ id: widget.id }, { signal });
    return { uses: whereUsed };
  } catch (readError) {
    if (isAbortError({ error: readError }) && signal.aborted) return null;
    return {};
  }
}
