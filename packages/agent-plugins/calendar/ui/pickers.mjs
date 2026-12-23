// Civil dates use UTC arithmetic so adding a calendar day never depends on the browser zone.
export function shiftDate({ date, days = 0, months = 0 }) {
  const value = new Date(date);
  if (months) value.setUTCMonth(value.getUTCMonth() + months, 1);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function wallClock({ timeZone }) {
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return (instant) => clock.format(new Date(instant)).replace(' ', 'T');
}

const dayMs = 86_400_000;

// The instant a wall time names in the zone of `wall`, refusing one that a clock change skips or repeats.
export function instantOf(local, wall) {
  const naive = Date.parse(`${local}Z`);
  const offset = (ms) => Date.parse(`${wall(ms)}Z`) - ms;
  const offsets = new Set([-dayMs, 0, dayMs].map((delta) => offset(naive + delta)));
  const matches = [...offsets].map((value) => naive - value).filter((ms) => ms + offset(ms) === naive);
  if (matches.length === 1) return { instant: new Date(matches[0]).toISOString() };
  return { error: matches.length ? 'TIME_AMBIGUOUS' : 'TIME_GAP' };
}

// An event with its own zone keeps it. Times typed or dropped here are wall times in the calendar's
// zone, so they are sent as the instants they name, which need no zone. All-day dates stay as they are.
export function keepZone({ patch, own, timeZone }) {
  const times = ['start', 'end'].filter((key) => patch[key] !== undefined);
  if (!own || own === timeZone || times.some((key) => patch[key].length === 10)) return patch;
  const wall = wallClock({ timeZone });
  const kept = { ...patch };
  delete kept.timeZone;
  for (const key of times) {
    const { instant, error } = instantOf(patch[key], wall);
    if (error) return { error };
    kept[key] = instant;
  }
  return kept;
}

// Find the first instant of the requested day, including zones that skip midnight.
function dayStart(date, wall) {
  let lower = Date.parse(date) - 86_400_000;
  let upper = lower + 172_800_000;
  while (upper - lower > 1) {
    const mid = Math.floor((upper + lower) / 2);
    if (wall(mid) < date) lower = mid;
    else upper = mid;
  }
  return new Date(upper).toISOString();
}

export function calendarLocale() {
  return globalThis.navigator?.language;
}

export function localeWeekStart(locale = calendarLocale()) {
  // Headless hosts may have no navigator. Keep Monday when there is no locale to resolve.
  if (!locale) return 1;
  const info = new Intl.Locale(locale);
  // Engines have shipped both a method and a getter for the same locale data.
  const week = info.getWeekInfo?.() ?? info.weekInfo;
  // Intl numbers Sunday as 7, while Date numbers it as 0.
  if (week) return week.firstDay % 7;
  // Older engines without locale week data only distinguish the US regional default.
  return info.region === 'US' ? 0 : 1;
}

export function visibleRange({ date, view, timeZone, locale, weekStart = localeWeekStart(locale) }) {
  const anchor = view === 'month' || view === 'list' ? date.slice(0, 8) + '01' : date;
  const daysBefore = view === 'day' || view === 'list' ? 0 : (new Date(anchor).getUTCDay() + 7 - weekStart) % 7;
  const first = shiftDate({ date: anchor, days: -daysBefore });
  const nextMonth = shiftDate({ date: anchor, months: 1 });
  const weeks = Math.ceil((Date.parse(nextMonth) - Date.parse(first)) / 604_800_000);
  const count = view === 'list' ? (Date.parse(nextMonth) - Date.parse(first)) / 86400000
    : view === 'day' ? 1 : view === 'week' ? 7 : weeks * 7;
  const days = Array.from({ length: count }, (_, days) => shiftDate({ date: first, days }));
  const wall = wallClock({ timeZone });
  const start = dayStart(first, wall);
  const end = dayStart(shiftDate({ date: first, days: count }), wall);
  return { days, range: { start, end, timeZone } };
}

// The exclusive dates that cover the typed times. The times are kept on the form for the way back.
function wholeDays(form, { start, end }) {
  const day = start.slice(0, 10);
  const last = end.slice(0, 10);
  form.dataset.startTime = start.slice(10);
  form.dataset.endTime = end.slice(10);
  if (last > day && end.slice(11) === '00:00') return [day, last];
  return [day, shiftDate({ date: last > day ? last : day, days: 1 })];
}

function timedSpan(form, { start, end }) {
  const day = start.slice(0, 10);
  const past = end.slice(0, 10);
  const startTime = form.dataset.startTime || 'T09:00';
  const endTime = form.dataset.endTime || 'T10:00';
  // An end at midnight is already the exclusive date.
  const last = past > day && endTime !== 'T00:00' ? shiftDate({ date: past, days: -1 }) : past;
  return [day + startTime, (last > day ? last : day) + endTime];
}

export function toggleAllDay({ form }) {
  const { allDay, start, end } = form.elements;
  // Changing an input's type clears it, so read both values first.
  const typed = { start: start.value, end: end.value };
  start.type = end.type = allDay.checked ? 'date' : 'datetime-local';
  if (!typed.start) return;
  [start.value, end.value] = (allDay.checked ? wholeDays : timedSpan)(form, typed);
}

export function readDraft({ form, timeZone }) {
  const { title, allDay, start, end, location, notes } = form.elements;
  if (!title.value.trim()) return { error: 'INVALID_TITLE' };
  if (!start.value || !end.value || start.value >= end.value) return { error: 'INVALID_SPAN' };
  return {
    title: title.value.trim(), allDay: allDay.checked, start: start.value, end: end.value,
    timeZone, location: location.value, notes: notes.value,
  };
}
