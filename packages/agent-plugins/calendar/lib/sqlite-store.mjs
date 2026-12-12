import { migrateCalendar } from './schema.mjs';
import { normalizeEvent } from './schemas.mjs';
import { bindCalendarStore } from './store.mjs';
import { CalendarRefusal, check } from './validate.mjs';

function decode(row) {
  try {
    const fields = { title: row.title, start: row.start, end: row.end, allDay: Boolean(row.all_day) };
    if (row.time_zone !== null) fields.timeZone = row.time_zone;
    if (row.location !== null) fields.location = row.location;
    if (row.notes !== null) fields.notes = row.notes;
    if (row.recurrence !== null) {
      fields.recurrence = JSON.parse(row.recurrence);
      check(fields.recurrence);
    }
    if (row.exceptions !== null) fields.exceptions = JSON.parse(row.exceptions);
    return {
      ...normalizeEvent(fields),
      id: row.id,
      etag: String(row.etag),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  } catch {
    // A broken series must never silently become a one-off event on the next edit.
    throw new CalendarRefusal('CORRUPT_EVENT');
  }
}

function values(event, workspaceId) {
  return [
    event.title, event.start, event.end, Number(event.allDay), event.timeZone ?? null,
    event.location ?? null, event.notes ?? null, JSON.stringify(event.recurrence) ?? null,
    JSON.stringify(event.exceptions) ?? null, Number(event.etag), event.updatedAt, workspaceId, event.id,
  ];
}

// Previously the contract assumed "The workspace owns the database and its lifetime."
// The host now owns the shared connection. No runtime needs to load a
// database driver just to work with the in-memory store.
export function createSqliteCalendarStore({ db, workspaceId, nowMs, newId } = {}) {
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) {
    throw new CalendarRefusal('INVALID_WORKSPACE_ID', 'Calendar SQLite storage requires a non-empty workspaceId.');
  }
  migrateCalendar({ db });
  const get = db.prepare('SELECT * FROM agent_plugin_calendar_events WHERE workspace_id = ? AND id = ?');
  const insert = db.prepare(`
    INSERT INTO agent_plugin_calendar_events
      (title, start, end, all_day, time_zone, location, notes, recurrence, exceptions,
       etag, updated_at, workspace_id, id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id, id) DO NOTHING
  `);
  const update = db.prepare(`
    UPDATE agent_plugin_calendar_events SET title = ?, start = ?, end = ?, all_day = ?, time_zone = ?,
      location = ?, notes = ?, recurrence = ?, exceptions = ?, etag = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ? AND etag = ?
  `);
  const remove = db.prepare('DELETE FROM agent_plugin_calendar_events WHERE workspace_id = ? AND id = ? AND etag = ?');
  // Date-only values float in the query zone. The instant predicate must compare
  // offsets, while a recurring master can outlive its stored end indefinitely.
  const list = db.prepare(`
    SELECT * FROM agent_plugin_calendar_events
    WHERE workspace_id = ? AND ((all_day = 1 AND start < ? AND (end > ? OR recurrence IS NOT NULL))
       OR (all_day = 0 AND julianday(start) < julianday(?)
           AND (julianday(end) > julianday(?) OR recurrence IS NOT NULL))
       OR (recurrence IS NOT NULL AND exceptions IS NOT NULL))
  `);
  const rows = {
    get(id) {
      const row = get.get(workspaceId, id);
      return row && decode(row);
    },
    insert(event) {
      check(insert.run(...values(event, workspaceId), event.createdAt).changes, 'CHANGED');
    },
    replace: (event, etag) => update.run(...values(event, workspaceId), etag).changes,
    remove: (id, etag) => remove.run(workspaceId, id, etag).changes,
    list: (range, days) => list.all(workspaceId, days.end, days.start, range.end, range.start).map(decode),
  };
  return bindCalendarStore({ rows, nowMs, newId });
}
