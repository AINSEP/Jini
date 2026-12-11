export class CalendarRefusal extends Error {
  constructor(code) {
    super(code);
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

export function timeZone(value) {
  check(typeof value === 'string' && /^[A-Za-z][A-Za-z_0-9+/-]*$/.test(value), 'INVALID_TIME_ZONE');
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch {
    throw new CalendarRefusal('INVALID_TIME_ZONE');
  }
}

const date = /^\d{4}-\d\d-\d\d$/;
const clock = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/;
const offset = /(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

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
