import { normalizeEvent } from './schemas.mjs';
import { CalendarRefusal } from './validate.mjs';

const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)$/;

function need(condition, message) {
  if (!condition) throw new CalendarRefusal('INVALID_INPUT', message);
}

function timestamp(value, name) {
  need(typeof value === 'string' && stamp.test(value) && Number.isFinite(Date.parse(value)),
    `${name} must be a timestamp with a UTC offset.`);
  return value;
}

function parse(item) {
  need(item && typeof item === 'object', 'The entry is not an event object.');
  const { id, etag, createdAt, updatedAt, deletedAt, ...fields } = item;
  need(typeof id === 'string' && id.length, 'id must be a non-empty string.');
  need(typeof etag === 'string' && /^[1-9]\d*$/.test(etag) && Number.isSafeInteger(Number(etag)),
    'etag must be a whole number above zero, given as a string.');
  const updated = timestamp(updatedAt, 'updatedAt');
  return {
    event: {
      ...normalizeEvent(fields), id, etag,
      createdAt: timestamp(createdAt ?? updated, 'createdAt'), updatedAt: updated,
    },
    deletedAt: (deletedAt ?? null) === null ? null : timestamp(deletedAt, 'deletedAt'),
  };
}

function reason(index, id, error) {
  const named = typeof id === 'string' && id.length ? { id } : {};
  const name = named.id === undefined ? `at position ${index}` : JSON.stringify(id);
  const code = error.code ?? 'INVALID_INPUT';
  const why = error.message === code ? `its event fields were refused (${code}).` : error.message;
  return { index, ...named, code, message: `Event ${name} was not imported: ${why}` };
}

/**
 * Saves events with their own ids, revisions and times. Each event is one write, so a
 * batch that stops part way can be run again. Nothing is published.
 */
export function importEvents({ rows, events, signal }) {
  need(Array.isArray(events), 'events must be an array.');
  const result = { imported: 0, skipped: 0, refused: 0, reasons: [] };
  const refuse = (...detail) => {
    result.refused += 1;
    result.reasons.push(reason(...detail));
  };
  for (const [index, item] of events.entries()) {
    signal?.throwIfAborted();
    let parsed;
    try {
      parsed = parse(item);
    } catch (error) {
      refuse(index, item?.id, error);
      continue;
    }
    const { event, deletedAt } = parsed;
    if (rows.add(event, deletedAt)) result.imported += 1;
    else if (rows.revision(event.id) === event.etag) result.skipped += 1;
    else refuse(index, event.id, new CalendarRefusal('CHANGED',
      `it is already saved at revision ${rows.revision(event.id)}, not ${event.etag}. The saved event was kept.`));
  }
  return result;
}
