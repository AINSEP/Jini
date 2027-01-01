import { overlaps } from './range.mjs';
import { span } from './schemas.mjs';
import { check, eventTime, timeZone } from './validate.mjs';

import { hostEventLink } from './host-event-link.mjs';

const sourceId = /^[a-z][a-z0-9_-]{0,63}$/;

function registeredSources(registry) {
  if (registry?.contract !== 'calendar.event-source') return [];
  return registry.list().map(({ provider, label }) => ({
    id: provider.id, label: provider.label ?? label,
    list: provider.list.bind(provider), get: provider.get?.bind(provider),
  }));
}

export function externalEventSources(sources = [], registry) {
  const active = new Map();
  // The host can supply a source explicitly to replace a registered default.
  for (const source of [...registeredSources(registry), ...sources]) {
    // The workspace's own provider is already read by the calendar store.
    if (!sourceId.test(source.id) || ['workspace', 'workspace-calendar', 'workspace_calendar'].includes(source.id)) continue;
    active.set(source.id, source);
  }
  return active;
}

function limitedText(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function externalTiming({ start, end, allDay, timeZone: zone }) {
  eventTime(start);
  check(allDay === (start.length === 10));
  // Some sources publish a point in time, with no duration.
  if (end !== undefined) span({ start, end });
  // Leave absent fields out: a host that checks tool results as strict JSON rejects `undefined`.
  return { start, ...(end !== undefined && { end }), allDay, ...(zone !== undefined && { timeZone: timeZone(zone) }) };
}

function projectHostEvent(row, source) {
  const { id, href } = row;
  check(typeof id === 'string' && id.length > 0 && id.length <= 256);
  const title = limitedText(row.title, 160);
  check(title);
  // Project the public fields explicitly so provider metadata and write tokens stay private.
  return {
    id, title, ...externalTiming(row), readOnly: true, sourceId: source.id,
    ...(typeof row.kindId === 'string' && { kindId: row.kindId }),
    sourceLabel: limitedText(source.label, 80) || source.id,
    label: limitedText(row.label, 80) || limitedText(source.label, 80) || source.id,
    location: limitedText(row.location, 1024), notes: limitedText(row.notes, 8192),
    ...hostEventLink(href),
  };
}

function visibleRow(row, source, range) {
  try {
    const event = projectHostEvent(row, source);
    return overlaps(event, range) ? [event] : [];
  } catch {
    // Providers are independent of the workspace store; a malformed row should not hide its neighbors.
    return [];
  }
}

async function withDeadline(signal, read) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  deadline.throwIfAborted();
  let stop;
  const aborted = new Promise((_, reject) => {
    stop = () => reject(deadline.reason);
    deadline.addEventListener('abort', stop, { once: true });
  });
  try {
    // Some hosts ignore cancellation. Stop waiting independently of the provider.
    return await Promise.race([aborted, read(deadline)]);
  } finally {
    deadline.removeEventListener('abort', stop);
  }
}

async function readSource(source, range, signal) {
  const rows = await withDeadline(signal, deadline => source.list({ ...range, signal: deadline }));
  signal.throwIfAborted();
  return rows.flatMap(row => visibleRow(row, source, range));
}

export async function listHostEvents({ eventSources, eventSourceRegistry, range, signal = new AbortController().signal }) {
  const sources = [...externalEventSources(eventSources, eventSourceRegistry).values()];
  const results = await Promise.allSettled(sources.map(source => readSource(source, range, signal)));
  signal.throwIfAborted();
  return {
    events: results.flatMap(result => result.status === 'fulfilled' ? result.value : []),
    // Only source identifiers are safe to report; exceptions can carry provider data.
    unavailableSources: sources.filter((_, index) => results[index].status === 'rejected').map(source => source.id),
  };
}

export async function getHostEvent({ source, id, range, signal = new AbortController().signal }) {
  if (source.get) {
    const row = await withDeadline(signal, deadline => source.get({ id, signal: deadline }));
    signal.throwIfAborted();
    return row?.id === id ? projectHostEvent(row, source) : null;
  }
  // List-only providers are resolved afresh from the requested time window.
  const rows = await readSource(source, range, signal);
  return rows.find(row => row.id === id) ?? null;
}
