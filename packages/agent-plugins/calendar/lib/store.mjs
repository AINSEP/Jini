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
      const timestamp = new Date(nowMs()).toISOString();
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
        updatedAt: new Date(nowMs()).toISOString(),
      };
      if (!rows.replace(updated, etag)) current(id, etag);
      await emit({ type: 'calendar.event.changed', id, event: updated });
      return updated;
    },

    async delete({ id, etag, signal }) {
      signal?.throwIfAborted();
      current(id, etag);
      if (!rows.remove(id, etag)) current(id, etag);
      await emit({ type: 'calendar.event.deleted', id });
    },
  };
  return store;
}

/** Each in-memory instance represents one workspace. */
export function createCalendarStore({ nowMs, newId, publish, report } = {}) {
  const events = new Map();
  const rows = {
    get: id => structuredClone(events.get(id)),
    insert(event) {
      check(!events.has(event.id), 'CHANGED');
      events.set(event.id, structuredClone(event));
    },
    replace(event) {
      events.set(event.id, structuredClone(event));
      return true;
    },
    remove: id => events.delete(id),
    list(range, days) {
      return Array.from(events.values()).filter(event => {
        if (!event.recurrence) return overlaps(event, range);
        // An exception may move into the window even before the first occurrence.
        if (event.exceptions?.length) return true;
        return event.allDay ? event.start < days.end : Date.parse(event.start) < Date.parse(range.end);
      }).map(event => structuredClone(event));
    },
  };
  return bindCalendarStore({ rows, nowMs, newId, publish, report });
}

/** Report subscriber failures separately because the calendar mutation has already committed. */
export async function publishCalendarChange({ publish, report, change }) {
  try {
    await publish?.(change);
  } catch (error) {
    report?.(error);
  }
}
