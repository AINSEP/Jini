export class CalendarRefusal extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'CalendarRefusal';
    this.code = code;
  }
}

export function check(condition, code = 'INVALID_INPUT') {
  if (!condition) throw new CalendarRefusal(code);
}

export function keys(value, allowed) {
  check(value && typeof value === 'object' && !Array.isArray(value));
  check(!Object.hasOwn(value, 'rrule'), 'UNSUPPORTED_RECURRENCE');
  check(Object.keys(value).every((key) => allowed.includes(key)));
}

const utcOffset = /[+-](?:[01]\d|2[0-3]):[0-5]\d/;
export const isFixedOffset = value => typeof value === 'string' && value.length === 6 && utcOffset.test(value);

export function timeZone(value) {
  check(isFixedOffset(value) || (typeof value === 'string' && /^[A-Za-z][A-Za-z_0-9+/-]*$/.test(value)), 'INVALID_TIME_ZONE');
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch {
    throw new CalendarRefusal('INVALID_TIME_ZONE');
  }
}

const date = /^\d{4}-\d\d-\d\d$/;
const clock = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/;
const offset = new RegExp(`(?:Z|${utcOffset.source})$`);

export function timeKind(value) {
  check(typeof value === 'string', 'INVALID_TIME');
  const day = value.slice(0, 10);
  // Date.parse normalizes February 30 into March, so check the round trip too.
  check(
    date.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day),
    'INVALID_TIME'
  );
  if (value === day) return 'date';
  check(clock.test(value.replace(offset, '')), 'INVALID_TIME');
  return offset.test(value) ? 'instant' : 'wall';
}

export function eventTime(value) {
  check(timeKind(value) !== 'wall', 'INVALID_TIME');
  return value;
}

// Installed modules and a host-created store can load different copies of
// CalendarRefusal. Share only reviewed codes across that boundary.
const publicCodes = new Set([
  'NOT_FOUND', 'CHANGED', 'INVALID_INPUT', 'INVALID_TIME_ZONE', 'INVALID_TIME',
  'INVALID_SPAN', 'INVALID_RANGE', 'TIME_GAP', 'TIME_AMBIGUOUS', 'INVALID_RECURRENCE',
  'DUPLICATE_EXCEPTION', 'UNSUPPORTED_RECURRENCE', 'EVENT_MISMATCH',
]);

function safeCode(error) {
  return error?.name === 'CalendarRefusal' && publicCodes.has(error.code) ? error.code : 'CALENDAR_UNAVAILABLE';
}

const mismatch = 'currentTitle or currentStart does not match this event, so nothing was changed. '
  + 'Read it again with calendar_get_event, giving occurrenceStart for one date of a repeating event.';

// A module URL can be shared by multiple workspaces. Bind the store on the
// loaded contribution before projection, never in process-global state.
export function calendarTool(run, describeAffectedResources) {
  function withWorkspace(workspace) {
    return {
      ...(describeAffectedResources ? { describeAffectedResources } : {}),
      async invoke({ input, signal, capabilities }) {
        try {
          signal?.throwIfAborted();
          const context = workspace ?? capabilities?.calendar;
          check(context?.store, 'CALENDAR_UNAVAILABLE');
          const zone = context.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
          return await run({ ...context, zone, input, signal });
        } catch (error) {
          if (signal?.aborted) return { error: 'ABORTED' };
          const code = safeCode(error);
          return { error: code, ...(code === 'EVENT_MISMATCH' ? { message: mismatch } : {}) };
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}

export function target(input, allowed, write = false) {
  keys(input, allowed);
  check(typeof input.eventId === 'string' && input.eventId.length);
  if (write) {
    check(input.scope === undefined || ['series', 'occurrence'].includes(input.scope));
    check((input.scope === 'occurrence') === (input.occurrenceStart !== undefined));
    if (input.occurrenceStart !== undefined) eventTime(input.occurrenceStart);
  }
  if (write) check(typeof input.etag === 'string' && input.etag.length);
}
