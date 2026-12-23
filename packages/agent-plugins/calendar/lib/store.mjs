import { importEvents } from './import-events.mjs';
import { bounds, dayBounds, overlaps } from './range.mjs';
import { getOccurrence } from './recurrence.mjs';
import { normalizeEvent } from './schemas.mjs';
import { CalendarRefusal, check } from './validate.mjs';

// Both adapters complete a read/modify/write without yielding. A database shared
// across processes must additionally compare the previous revision in the write.
export function bindCalendarStore({ rows, nowMs = Date.now, newId = () => globalThis.crypto.randomUUID(), publish, report }) {
  function current(id, etag) {
    const event = rows.get(id);
    check(event, 'NOT_FOUND');
    check(event.etag === etag, 'CHANGED');
    return event;
  }

  function changeException({ id, etag, originalStart, signal }, exception) {
    signal?.throwIfAborted();
    const event = current(id, etag);
    // Check the original rule even for a previously cancelled occurrence.
    check(event.recurrence && getOccurrence({ event: { ...event, exceptions: [] }, originalStart }), 'NOT_FOUND');
    const existing = event.exceptions ?? [];
    const exceptions = existing.filter(item => Date.parse(item.originalStart) !== Date.parse(originalStart));
    if (exception) exceptions.push(exception);
    else check(exceptions.length < existing.length, 'NOT_FOUND');
    return store.update({ id, etag, event: { exceptions }, signal });
  }

  const emit = change => publishCalendarChange({ publish, report, change });
  const now = () => new Date(nowMs()).toISOString();

  function trashed(id, etag) {
    const event = rows.tombstone(id);
    check(event, 'NOT_FOUND');
    check(event.etag === etag, 'CHANGED');
    return event;
  }

  function skipper(onSkipped) {
    return id => {
      const message = `Calendar event ${JSON.stringify(id)} could not be read and was left out of the list.`;
      report?.(new CalendarRefusal('CORRUPT_EVENT', message));
      onSkipped?.({ id });
    };
  }

  const store = {
    async addException({ exception, ...input }) {
      return changeException({ ...input, originalStart: exception.originalStart }, exception);
    },

    async removeException(input) {
      return changeException(input);
    },

    async listByRange({ signal, onSkipped, ...range }) {
      signal?.throwIfAborted();
      bounds(range);
      return rows.list(range, dayBounds(range), skipper(onSkipped));
    },

    async get({ id, signal }) {
      signal?.throwIfAborted();
      return rows.get(id);
    },

    async create({ event, signal }) {
      signal?.throwIfAborted();
      const timestamp = now();
      const created = {
        ...normalizeEvent(event),
        id: newId(),
        etag: '1',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      rows.insert(created);
      // Subscribers reread by id, so a new event is just another change to them.
      await emit({ type: 'calendar.event.changed', id: created.id, event: created });
      return created;
    },

    async update({ id, etag, event, signal }) {
      signal?.throwIfAborted();
      const previous = current(id, etag);
      const updated = {
        ...normalizeEvent(event, previous),
        id,
        etag: String(Number(etag) + 1),
        createdAt: previous.createdAt,
        updatedAt: now(),
      };
      if (!rows.replace(updated, etag)) current(id, etag);
      await emit({ type: 'calendar.event.changed', id, event: updated });
      return updated;
    },

    async delete({ id, etag, signal }) {
      signal?.throwIfAborted();
      // This reads the event first, so one that cannot be decoded is never mutated.
      current(id, etag);
      const deletedAt = now();
      // The new revision is the restore token, so it cannot restore a later deletion.
      const revision = rows.remove(id, etag, deletedAt);
      check(revision, 'CHANGED');
      await emit({ type: 'calendar.event.deleted', id, etag: revision });
      return { id, etag: revision, deletedAt };
    },

    async restore({ id, etag, signal }) {
      signal?.throwIfAborted();
      // Reading it first validates the saved event before making it visible again.
      const event = trashed(id, etag);
      const updatedAt = now();
      const revision = rows.restore(id, etag, updatedAt);
      // The restore must still target the same tombstone after a competing write.
      check(revision, 'CHANGED');
      const restored = { ...event, etag: revision, updatedAt };
      await emit({ type: 'calendar.event.changed', id, event: restored });
      return restored;
    },

    /** Removes one deleted event for good. For the host's Trash, never an assistant tool. */
    async purge({ id, etag, signal }) {
      signal?.throwIfAborted();
      trashed(id, etag);
      check(rows.purge(id, etag), 'CHANGED');
      return { id };
    },

    async importEvents({ events, signal }) {
      return importEvents({ rows, events, signal });
    },
  };
  return store;
}

function inWindow(event, range, days) {
  if (!event.recurrence) return overlaps(event, range);
  // An exception may move into the window even before the first occurrence.
  if (event.exceptions?.length) return true;
  return event.allDay ? event.start < days.end : Date.parse(event.start) < Date.parse(range.end);
}

function memoryRows() {
  // id -> { event, deletedAt }. A deleted event stays until it is purged.
  const records = new Map();
  const live = id => records.get(id)?.deletedAt === null ? records.get(id).event : undefined;
  const dead = id => records.get(id)?.deletedAt ? records.get(id).event : undefined;

  function advance(id, updatedAt, deletedAt) {
    const { event } = records.get(id);
    const etag = String(Number(event.etag) + 1);
    records.set(id, { event: { ...event, etag, updatedAt }, deletedAt });
    return etag;
  }

  const rows = {
    get: id => structuredClone(live(id)),
    add(event, deletedAt) {
      if (records.has(event.id)) return false;
      records.set(event.id, { event: structuredClone(event), deletedAt });
      return true;
    },
    insert: event => check(rows.add(event, null), 'CHANGED'),
    replace(event) {
      records.set(event.id, { event: structuredClone(event), deletedAt: null });
      return true;
    },
    revision: id => records.get(id)?.event.etag,
    remove: (id, etag, deletedAt) => live(id)?.etag === etag ? advance(id, deletedAt, deletedAt) : undefined,
    tombstone: id => structuredClone(dead(id)),
    restore: (id, etag, updatedAt) => dead(id)?.etag === etag ? advance(id, updatedAt, null) : undefined,
    purge: (id, etag) => dead(id)?.etag === etag && records.delete(id),
    list: (range, days) => Array.from(records.values())
      .filter(({ event, deletedAt }) => deletedAt === null && inWindow(event, range, days))
      .map(({ event }) => structuredClone(event)),
  };
  return rows;
}

/** Each in-memory instance represents one workspace. */
export function createCalendarStore({ nowMs, newId, publish, report } = {}) {
  return bindCalendarStore({ rows: memoryRows(), nowMs, newId, publish, report });
}

/** Report subscriber failures separately because the calendar mutation has already committed. */
export async function publishCalendarChange({ publish, report, change }) {
  try {
    await publish?.(change);
  } catch (error) {
    report?.(error);
  }
}
