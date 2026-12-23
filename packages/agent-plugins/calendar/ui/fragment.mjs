import { empty, limit, loading, more } from './copy.mjs';
import { calendarLocale, shiftDate, visibleRange, wallClock } from './pickers.mjs';
import { daySpan, layoutDay } from './timeline.mjs';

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

// A card drawn shorter than this has room for one line of text.
const isShort = ({ start, end }) => end - start < 45;

// Timed cards wrap their text inside the card's height; `place` is set only on an hour grid. A
// short one puts the title first, so that a narrow column cuts off the time and not the title.
function card(time, title, place) {
  const clock = `<strong>${escape(time)}</strong>`;
  if (!place) return `${clock} ${title}`;
  const text = isShort(place) ? `${title} ${clock}` : `${clock} ${title}`;
  return `<span class="jini-calendar__label">${text}</span>`;
}

function placement(place) {
  if (!place) return '';
  const box = ['start', 'end', 'column', 'width', 'columns'].map((key) => ` data-${key}="${place[key]}"`).join('');
  return isShort(place) ? `${box} data-short` : box;
}

function entry(event, index, active, place) {
  const movable = !event.originalStart && !event.recurrence;
  const time = event.allDay ? 'All day' : event.start.slice(11, 16);
  const title = escape(event.title);
  return `<div class="jini-calendar__entry"${placement(place)}>
    <button type="button" class="jini-calendar__event" data-action="select" data-index="${index}"
      draggable="${movable}" aria-pressed="${active}" title="${title}">
      ${card(time, title, place)}
    </button>
    ${movable ? `<span class="jini-calendar__resize" title="Drag to change end day" draggable="true" data-resize="${index}">↔</span>` : ''}
  </div>`;
}

function displayEvent(event, wall) {
  if (event.allDay) return { ...event, last: shiftDate({ date: event.end, days: -1 }) };
  return {
    ...event, start: wall(event.start), end: wall(event.end),
    minutes: (Date.parse(event.end) - Date.parse(event.start)) / 60_000,
    last: wall(Date.parse(event.end) - 1).slice(0, 10),
  };
}

// A point in time, such as a publication, has no end and stays on its start day.
function displayHostEvent(event, wall) {
  const end = event.end ?? (event.allDay
    ? shiftDate({ date: event.start, days: 1 }) : new Date(Date.parse(event.start) + 60_000).toISOString());
  return displayEvent({ ...event, end }, wall);
}

// The host owns these: no drag, resize or selection, only a way to open one.
function hostEntry(event, index, place) {
  const time = event.allDay ? 'All day' : event.start.slice(11, 16);
  const title = escape(event.title);
  return `<div class="jini-calendar__entry"${placement(place)}>
    <button type="button" class="jini-calendar__event jini-calendar__host" data-action="host" data-host="${index}"
      draggable="false" title="${title}">
      ${card(time, title, place)}
    </button>
  </div>`;
}

function dayChips({ entries, hosted, current, wall }) {
  return [
    ...entries.map((event, index) => ({ event, html: (place) => entry(event, index, current === event, place) })),
    ...hosted.map((item, index) => {
      const event = displayHostEvent(item, wall);
      return { event, html: (place) => hostEntry(event, index, place) };
    }),
  ];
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

function statusText(pending, count, hosted) {
  if (pending) return loading;
  if (count === 200) return limit;
  return count || hosted ? '' : empty;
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

// Intl has no name for the list view, so only hosts can translate that one.
function viewNames(locale, labels) {
  const names = new Intl.DisplayNames(locale ? [locale] : [], { type: 'dateTimeField' });
  return { day: names.of('day'), week: names.of('weekOfYear'), month: names.of('month'), list: 'list', ...labels };
}

function calendarToolbar({ view, heading, pending, names }) {
  // The list navigates by civil month, just like the month grid.
  const period = view === 'list' ? 'month' : view;
  return `<div class="jini-calendar__toolbar">
      ${navigationButton('prev', `Previous ${period}`, '‹')}
      ${navigationButton('next', `Next ${period}`, '›')}
      <button type="button" data-action="today">Today</button>
      <h2>${escape(heading)}</h2>
      <select aria-label="View" data-view="${escape(view)}">
        ${['day', 'week', 'month', 'list'].map((key) => `<option value="${key}" ${view === key ? 'selected' : ''}>${escape(names[key])}</option>`).join('')}
      </select>
      <button type="button" data-action="new" ${pending ? 'disabled' : ''} class="jini-calendar__primary">+ New event</button>
    </div>`;
}

// A month cell has room for two chips and the overflow button.
const monthLimit = 2;

const markup = (chips) => chips.map(({ html }) => html()).join('');

function monthChips(day, chips) {
  if (chips.length <= monthLimit) return markup(chips);
  const label = escape(more(chips.length - monthLimit));
  return `${markup(chips.slice(0, monthLimit))}
    <button type="button" class="jini-calendar__more" data-action="day" data-date="${escape(day)}">${label}</button>`;
}

const hours = Array.from({ length: 24 }, (_, hour) => hour);

// Cards follow the hour cells, in time order, so that they also read correctly as a plain list.
function timedCards(day, chips) {
  const spans = chips.filter(({ event }) => !event.allDay)
    .map(({ event, html }) => ({ ...daySpan(event, day), html }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  return layoutDay(spans).map((place) => place.html(place)).join('');
}

function hourSlots(day, chips) {
  return `<div class="jini-calendar__allday">${markup(chips.filter(chip => chip.event.allDay))}</div>
    <div class="jini-calendar__timed">
    ${hours.map(hour => `<div class="jini-calendar__hour" data-hour="${hour}"></div>`).join('')}
    ${timedCards(day, chips)}</div>`;
}

function hourAxis(view, locale) {
  if (view !== 'day' && view !== 'week') return '';
  const format = new Intl.DateTimeFormat(locale, { hour: 'numeric', timeZone: 'UTC' });
  // The two blank rows line up with the date button and the all-day events.
  return `<div class="jini-calendar__axis" aria-hidden="true"><span></span><span></span><div>
    ${hours.map(hour => `<span class="jini-calendar__tick">${escape(format.format(Date.UTC(2000, 0, 1, hour)))}</span>`).join('')}</div></div>`;
}

function dayContent(view, day, chips) {
  if (view === 'month') return monthChips(day, chips);
  return hourSlots(day, chips);
}

/**
 * @param {import('../lib/types.js').CalendarDisplayOptions & {
 *   today: string, selected?: string, view?: import('../lib/types.js').CalendarView,
 *   events?: import('../lib/types.js').CalendarOccurrence[], date?: string, pending?: boolean,
 *   mode?: string, scope?: string, master?: import('../lib/types.js').CalendarEvent,
 *   originalStart?: string, draftDate?: string, days?: string[],
 *   viewLabels?: import('../lib/types.js').CalendarDisplayOptions['viewLabels'],
 *   hostEvents?: import('../lib/types.js').CalendarHostEvent[],
 * }} config
 */
export function renderCalendarFragment({
  today, selected, view = 'month', events = [], timeZone, date = today, locale = calendarLocale(),
  weekStart, pending, mode, scope, master, originalStart, draftDate, viewLabels, hostEvents = [],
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
  const dayNumber = new Intl.NumberFormat(locale, { useGrouping: false });
  const all = dayChips({ entries, hosted: hostEvents, current, wall });
  const cells = days.map((day) => {
    const chips = all.filter(({ event }) => event.start.slice(0, 10) <= day && event.last >= day);
    if (view === 'list') {
      const content = markup(chips);
      return content ? `<li data-day="${escape(day)}"><h3>${escape(day)}</h3>${content}</li>` : '';
    }
    const outside = view === 'month' && day.slice(0, 7) !== date.slice(0, 7);
    // Adjacent dates use the same visual rhythm, with their month available on hover.
    const dateTitle = outside ? ` title="${escape(monthDay.format(new Date(day)))}"` : '';
    const number = escape(dayNumber.format(Number(day.slice(8))));
    return `<div class="jini-calendar__day" data-day="${escape(day)}" data-today="${today === day}"
      data-outside="${outside}">
      <button type="button" data-action="new" ${pending ? 'disabled' : ''} data-date="${escape(day)}" aria-label="Add event on ${escape(day)}"${dateTitle}>
        ${weekdayLabel(day, weekday, weekdayNarrow)} <strong>${number}</strong><span class="jini-calendar__add" aria-hidden="true">+</span>
      </button>${dayContent(view, day, chips)}</div>`;
  }).join('');
  const panel = panelContent({ mode, draftDate, date, scope, event: events[selectedIndex], locale, timeZone,
    current: master && mode === 'edit' ? displayEvent(master, wall) : current });
  return `${calendarToolbar({ view, heading, pending, names: viewNames(locale, viewLabels) })}
    <div class="jini-calendar__legend">Workspace calendar · ${escape(timeZone)}</div>
    <div role="status">${statusText(pending, events.length, hostEvents.length)}</div>
    <div class="jini-calendar__layout">
      ${view === 'list' ? `<ul class="jini-calendar__list">${cells}</ul>`
        : `<div class="jini-calendar__grid" data-view="${escape(view)}">${weekdayHeader(view, days, weekday, weekdayNarrow)}${hourAxis(view, locale)}${cells}</div>`}${panel}
    </div>`;
}
