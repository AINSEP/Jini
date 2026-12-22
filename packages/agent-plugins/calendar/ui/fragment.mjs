import { empty, limit, loading } from './copy.mjs';
import { calendarLocale, shiftDate, visibleRange, wallClock } from './pickers.mjs';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '=': '&#61;' };
function escape(value = '') {
  return String(value).replace(/[&<>"'=]/g, (char) => entities[char]);
}

function editor(day, event, scope) {
  const { title, start = day + 'T09:00', end = day + 'T10:00', allDay, location, notes } = event ?? {};
  const type = allDay ? 'date' : 'datetime-local';
  const initial = (value) => escape(value.replace(/(T\d\d:\d\d):00$/, '$1'));
  return `<form class="jini-calendar__panel">
    <h3>${scope ? 'Edit ' + escape(scope) : event ? 'Edit event' : 'New event'}</h3>
    <label>Title<input name="title" required maxlength="160" value="${escape(title)}"></label>
    <label><input type="checkbox" name="allDay" ${allDay ? 'checked' : ''}> All day</label>
    <label>Start<input name="start" type="${type}" required value="${initial(start)}" step="any"></label>
    <label>End (exclusive)<input name="end" type="${type}" required value="${initial(end)}" step="any"></label>
    <label>Location<input name="location" maxlength="1024" value="${escape(location)}"></label>
    <label>Notes<textarea name="notes" maxlength="8192">${escape(notes)}</textarea></label>
    <div><button type="submit" class="jini-calendar__primary">Save</button>
    <button type="button" data-action="cancel">Cancel</button></div>
  </form>`;
}

function detailDates(event, locale, timeZone) {
  // All-day dates are civil dates stored with an exclusive end. UTC keeps the date unchanged.
  const options = event.allDay
    ? { dateStyle: 'medium', timeZone: 'UTC' }
    : { dateStyle: 'medium', timeStyle: 'short', timeZone: event.timeZone ?? timeZone };
  const format = new Intl.DateTimeFormat(locale, options);
  const end = event.allDay ? shiftDate({ date: event.end, days: -1 }) : event.end;
  const first = format.format(new Date(event.start));
  return event.allDay && end === event.start ? first : `${first} – ${format.format(new Date(end))}`;
}

function details(event, deleting, scope, locale, timeZone) {
  return `<aside class="jini-calendar__panel">
    <h3>${escape(event.title)}</h3>
    <div>${escape(detailDates(event, locale, timeZone))}</div>
    <strong>${escape(event.location)}</strong>
    <div class="jini-calendar__notes">${escape(event.notes)}</div>
    ${deleting
      ? `<button data-action="confirm-delete" type="button">${scope === 'occurrence' ? 'Cancel this occurrence' : scope === 'series' ? 'Permanently delete whole series' : 'Permanently delete event'}</button>`
      : '<div><button data-action="edit" type="button">Edit</button> <button type="button" data-action="delete">Delete</button></div>'}
    <button type="button" data-action="cancel">${deleting ? 'Cancel' : 'Close'}</button>
  </aside>`;
}

function entry(event, index, active) {
  const movable = !event.originalStart && !event.recurrence;
  const time = event.allDay ? 'All day' : event.start.slice(11, 16);
  const title = escape(event.title);
  return `<div class="jini-calendar__entry">
    <button type="button" class="jini-calendar__event" data-action="select" data-index="${index}"
      draggable="${movable}" aria-pressed="${active}" title="${title}">
      <strong>${escape(time)}</strong> ${title}
    </button>
    ${movable ? `<span class="jini-calendar__resize" title="Drag to change end day" draggable="true" data-resize="${index}">↔</span>` : ''}
  </div>`;
}

function displayEvent(event, wall) {
  if (event.allDay) return { ...event, last: shiftDate({ date: event.end, days: -1 }) };
  return {
    ...event, start: wall(event.start), end: wall(event.end),
    last: wall(Date.parse(event.end) - 1).slice(0, 10),
  };
}

function panelContent({ mode, draftDate, date, current, scope, event, locale, timeZone }) {
  if (mode === 'choose') return `<aside class="jini-calendar__panel">
    <h3>Apply change to</h3>
    <button type="button" data-action="occurrence">This occurrence</button>
    <button type="button" data-action="series">Whole series</button>
    <button type="button" data-action="cancel">Cancel</button></aside>`;
  if (mode === 'new' || mode === 'edit') return editor(draftDate ?? date, current, scope);
  return event ? details(event, mode === 'delete', scope, locale, timeZone) : '';
}

function statusText(pending, count) {
  if (pending) return loading;
  if (count === 200) return limit;
  return count ? '' : empty;
}

function calendarHeading({ locale, view, days, date }) {
  const caption = new Intl.DateTimeFormat(locale, {
    month: 'long', year: 'numeric', timeZone: 'UTC', day: view === 'month' || view === 'list' ? undefined : 'numeric',
  });
  return view === 'week'
    ? caption.formatRange(new Date(days[0]), new Date(days.at(-1))) : caption.format(new Date(date));
}

function weekdayLabel(day, weekday, weekdayNarrow) {
  const date = new Date(day);
  const label = escape(weekday.format(date));
  return `<span class="jini-calendar__dow" title="${label}"><span class="jini-calendar__dow-long">${label}</span><span class="jini-calendar__dow-narrow" aria-hidden="true">${escape(weekdayNarrow.format(date))}</span></span>`;
}

function weekdayHeader(view, days, weekday, weekdayNarrow) {
  // The day view and list already identify their dates without a seven-column header.
  if (view !== 'month' && view !== 'week') return '';
  return `<div class="jini-calendar__weekdays">${days.slice(0, 7).map(day => weekdayLabel(day, weekday, weekdayNarrow)).join('')}</div>`;
}

function navigationButton(action, label, icon) {
  return `<button class="jini-calendar__nav" type="button" data-action="${action}" aria-label="${label}" title="${label}"><span aria-hidden="true">${icon}</span></button>`;
}

function calendarToolbar(view, heading, pending) {
  // The list navigates by civil month, just like the month grid.
  const period = view === 'list' ? 'month' : view;
  return `<div class="jini-calendar__toolbar">
      ${navigationButton('prev', `Previous ${period}`, '‹')}
      ${navigationButton('next', `Next ${period}`, '›')}
      <button type="button" data-action="today">Today</button>
      <h2>${escape(heading)}</h2>
      <select aria-label="View" data-view="${escape(view)}">
        ${['day', 'week', 'month', 'list'].map((key) => `<option value="${key}" ${view === key ? 'selected' : ''}>${key}</option>`).join('')}
      </select>
      <button type="button" data-action="new" ${pending ? 'disabled' : ''} class="jini-calendar__primary">+ New event</button>
    </div>`;
}

/**
 * @param {import('../lib/types.js').CalendarDisplayOptions & {
 *   today: string, selected?: string, view?: import('../lib/types.js').CalendarView,
 *   events?: import('../lib/types.js').CalendarOccurrence[], date?: string, pending?: boolean,
 *   mode?: string, scope?: string, master?: import('../lib/types.js').CalendarEvent,
 *   originalStart?: string, draftDate?: string, days?: string[],
 * }} config
 */
export function renderCalendarFragment({
  today, selected, view = 'month', events = [], timeZone, date = today, locale = calendarLocale(),
  weekStart, pending, mode, scope, master, originalStart, draftDate,
  days = visibleRange({ date, view, timeZone, locale, weekStart }).days,
}) {
  const wall = wallClock({ timeZone });
  const entries = events.map((event) => displayEvent(event, wall));
  const selectedIndex = events.findIndex((event) =>
    event.id === selected && (!originalStart || originalStart === event.originalStart));
  const current = entries[selectedIndex];
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const weekdayNarrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const heading = calendarHeading({ locale, view, days, date });
  const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const cells = days.map((day) => {
    const content = entries.map((event, index) =>
      event.start.slice(0, 10) <= day && event.last >= day ? entry(event, index, current === event) : '',
    ).join('');
    if (view === 'list') {
      return content ? `<li data-day="${escape(day)}"><h3>${escape(day)}</h3>${content}</li>` : '';
    }
    const outside = view === 'month' && day.slice(0, 7) !== date.slice(0, 7);
    // A bare number from the previous or next month reads as this month's.
    const number = outside ? escape(monthDay.format(new Date(day))) : Number(day.slice(8));
    return `<div class="jini-calendar__day" data-day="${escape(day)}" data-today="${today === day}"
      data-outside="${outside}">
      <button type="button" data-action="new" ${pending ? 'disabled' : ''} data-date="${escape(day)}" aria-label="Add event on ${escape(day)}">
        ${weekdayLabel(day, weekday, weekdayNarrow)} <strong>${number}</strong>
      </button>${content}</div>`;
  }).join('');
  const panel = panelContent({ mode, draftDate, date, scope, event: events[selectedIndex], locale, timeZone,
    current: master && mode === 'edit' ? displayEvent(master, wall) : current });
  return `${calendarToolbar(view, heading, pending)}
    <div class="jini-calendar__legend">Workspace calendar · ${escape(timeZone)}</div>
    <div role="status">${statusText(pending, events.length)}</div>
    <div class="jini-calendar__layout">
      ${view === 'list' ? `<ul class="jini-calendar__list">${cells}</ul>`
        : `<div class="jini-calendar__grid" data-view="${escape(view)}">${weekdayHeader(view, days, weekday, weekdayNarrow)}${cells}</div>`}${panel}
    </div>`;
}
