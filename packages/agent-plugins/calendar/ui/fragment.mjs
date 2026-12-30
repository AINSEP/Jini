import { hostEventLink } from '../lib/host-event-link.mjs';
import { calendarText } from './copy.mjs';
import { calendarLocale, shiftDate, visibleRange, wallClock } from './pickers.mjs';
import { daySpan, layoutDay } from './timeline.mjs';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '=': '&#61;' };
function escape(value = '') {
  return String(value).replace(/[&<>"'=]/g, (char) => entities[char]);
}

function editorHeading({ text, event, scope }) {
  if (scope) return scope === 'series' ? text.editSeries : text.editOccurrence;
  return event ? text.editEvent : text.newEvent;
}

function editor({ text, day, event, scope, draft }) {
  const { title: name, start = day + 'T09:00', end = day + 'T10:00', allDay, location, notes } = event ?? draft ?? {};
  const type = allDay ? 'date' : 'datetime-local';
  const initial = (value) => escape(value.replace(/(T\d\d:\d\d):00$/, '$1'));
  return `<form class="jini-calendar__panel">
    <h3>${escape(editorHeading({ text, event, scope }))}</h3>
    <label>${escape(text.title)}<input name="title" required maxlength="160" value="${escape(name)}"></label>
    <label><input type="checkbox" name="allDay" ${allDay ? 'checked' : ''}> ${escape(text.allDay)}</label>
    <label>${escape(text.start)}<input name="start" type="${type}" required value="${initial(start)}" step="any"></label>
    <label><span data-end-label>${escape(allDay ? text.end : text.endTimed)}</span><input name="end" type="${type}" required value="${initial(end)}" step="any"></label>
    <label>${escape(text.location)}<input name="location" maxlength="1024" value="${escape(location)}"></label>
    <label>${escape(text.notes)}<textarea name="notes" maxlength="8192">${escape(notes)}</textarea></label>
    <div><button type="submit" class="jini-calendar__primary">${escape(text.save)}</button>
    <button type="button" data-action="cancel">${escape(text.cancel)}</button></div>
  </form>`;
}

function detailDates(event, locale, timeZone) {
  // All-day dates are civil dates stored with an exclusive end. UTC keeps the date unchanged.
  const options = event.allDay
    ? { dateStyle: 'medium', timeZone: 'UTC' }
    : { dateStyle: 'medium', timeStyle: 'short', timeZone: event.timeZone ?? timeZone };
  const format = new Intl.DateTimeFormat(locale, options);
  const first = format.format(new Date(event.start));
  // A host's point in time has no end.
  if (!event.end) return first;
  const end = event.allDay ? shiftDate({ date: event.end, days: -1 }) : event.end;
  return event.allDay && end === event.start ? first : `${first} – ${format.format(new Date(end))}`;
}

function deleteLabel({ text, scope }) {
  if (scope === 'occurrence') return text.cancelOccurrence;
  return scope === 'series' ? text.deleteSeries : text.deleteEvent;
}

// Moves the end without the editor or a drag, which a touch screen cannot do. Only for an event
// that can be resized.
function lengthControls({ text, event }) {
  if (event.originalStart || event.recurrence) return '';
  const button = (action, label) => `<button type="button" data-action="${action}">${escape(label)}</button>`;
  const [earlier, later] = event.allDay ? [text.endDayEarlier, text.endDayLater] : [text.endEarlier, text.endLater];
  return `<div>${button('end-earlier', earlier)} ${button('end-later', later)}</div>`;
}

// After the choice between one occurrence and the series, the second choice's place must not hold the
// button that deletes, or a slow second click would confirm. The one that keeps the event is put there.
function deleteButtons({ text, scope }) {
  const remove = `<button data-action="confirm-delete" type="button">${escape(deleteLabel({ text, scope }))}</button>`;
  const keep = `<button type="button" data-action="cancel">${escape(text.cancel)}</button>`;
  return scope ? `${keep}\n    ${remove}` : `${remove}\n    ${keep}`;
}

function details({ text, event, mode, scope, locale, timeZone }) {
  const deleting = mode === 'delete';
  return `<aside class="jini-calendar__panel" tabindex="-1" aria-label="${escape(event.title)}">
    <h3>${escape(event.title)}</h3>
    <div>${escape(detailDates(event, locale, timeZone))}</div>
    <strong>${escape(event.location)}</strong>
    <div class="jini-calendar__notes">${escape(event.notes)}</div>
    ${deleting ? '' : lengthControls({ text, event })}
    ${deleting
      ? deleteButtons({ text, scope })
      : `<div><button data-action="edit" type="button">${escape(text.edit)}</button> <button type="button" data-action="delete">${escape(text.delete)}</button></div>
    <button type="button" data-action="cancel">${escape(text.close)}</button>`}
  </aside>`;
}

function hostOpenButton({ item, canOpen, text }) {
  return canOpen ? `<button data-action="host-open" type="button">${escape(item.actionLabel ?? text.open)}</button>` : '';
}

function hostDetails({ text, item, canOpen, locale, timeZone }) {
  if (!item) return '';
  const { href } = hostEventLink(item.href);
  return `<aside class="jini-calendar__panel" tabindex="-1" aria-label="${escape(item.title)}">
    <h3>${escape(item.title)}</h3>
    <div>${escape(detailDates(item, locale, timeZone))}</div>
    <div class="jini-calendar__note">${escape(item.note)}</div>
    <div class="jini-calendar__notes">${escape(item.details)}</div>
    ${href ? `<a href="${escape(href)}">${escape(text.open)}</a>` : hostOpenButton({ item, canOpen: canOpen && !item.readOnly, text })}
    <button type="button" data-action="cancel">${escape(text.close)}</button>
  </aside>`;
}

// A card drawn shorter than this has room for one line of text.
const isShort = ({ start, end }) => end - start < 45;

// Timed cards wrap their text inside the card's height; `place` is set only on an hour grid. A
// short one puts the title first, so that a narrow column cuts off the time and not the title.
function card({ time, shortTime, title, place }) {
  const compact = shortTime ? `<strong class="jini-calendar__clock-short" hidden>${escape(shortTime)}</strong>` : '';
  const clock = `<strong class="jini-calendar__clock">${escape(time)}</strong>${compact}`;
  if (!place && !shortTime) return `${clock} ${title}`;
  const name = `<span class="jini-calendar__event-title">${title}</span>`;
  const text = place && isShort(place) ? `${name} ${clock}` : `${clock} ${name}`;
  const wrapper = place ? 'jini-calendar__label' : 'jini-calendar__chip-label';
  return `<span class="${wrapper}">${text}</span>`;
}

function placement(place) {
  if (!place) return '';
  const box = ['start', 'end', 'column', 'width', 'columns'].map((key) => ` data-${key}="${place[key]}"`).join('');
  return isShort(place) ? `${box} data-short` : box;
}

const timeLabel = (text, event) => event.allDay ? text.allDay : text.clock(event.start);
const shortTimeLabel = (event, view) =>
  !event.allDay && (view === 'month' || view === 'week') ? event.start.slice(11, 16) : '';

// A card on the hours can be too narrow or short for its time, which its tooltip then gives.
const tooltip = ({ title, time, place }) => place ? `${title}, ${escape(time)}` : title;

function entry({ text, event, index, active, place, view }) {
  const movable = !event.originalStart && !event.recurrence;
  const time = timeLabel(text, event);
  const title = escape(event.title);
  return `<div class="jini-calendar__entry"${placement(place)}>
    <button type="button" class="jini-calendar__event" data-action="select" data-index="${index}" data-source="workspace"
      draggable="${movable}" aria-pressed="${active}" title="${tooltip({ title, time, place })}">
      ${card({ time, shortTime: shortTimeLabel(event, view), title, place })}
    </button>
    ${movable ? `<span class="jini-calendar__resize" title="${escape(text.resize)}" draggable="true" data-resize="${index}">↔</span>` : ''}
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

// The host owns these: no resize or editing. A movable one can be dragged; the host does the move.
function hostEntry({ text, event, index, active, movable, place, view }) {
  const time = timeLabel(text, event);
  const title = escape(event.title);
  const source = event.source ? ` data-source="${escape(event.source)}"` : '';
  return `<div class="jini-calendar__entry"${placement(place)}>
    <button type="button" class="jini-calendar__event jini-calendar__host" data-action="host" data-host="${index}"${source}
      draggable="${movable}"${active ? ' aria-pressed="true"' : ''} title="${tooltip({ title, time, place })}">
      ${card({ time, shortTime: shortTimeLabel(event, view), title, place })}
    </button>
  </div>`;
}

function dayChips({ text, entries, hosted, current, pressed, canMove, wall, hidden, view }, /** @type {Set<string> | undefined} */ hiddenKinds) {
  const chips = [
    ...entries.map((event, index) => ({
      event, source: 'workspace', html: (place) => entry({ text, event, index, active: current === event, place, view }),
    })),
    ...hosted.map((item, index) => {
      const event = displayHostEvent(item, wall);
      const flags = { active: item.id === pressed, movable: Boolean(item.movable && canMove) };
      return { event, source: item.source, html: (place) => hostEntry({ text, event, index, place, view, ...flags }) };
    }),
  ].filter(({ source }) => !hidden.has(source));
  return hiddenKinds ? chips.filter(({ event }) => !hiddenKinds.has(event.kindId)) : chips;
}

// The calendar's own events are the "workspace" source; a host entry with that id renames or colours it.
export function calendarSources({ sources = [], text }) {
  const own = { id: 'workspace', name: text.workspace, ...sources.find(({ id }) => id === 'workspace') };
  return [own, ...sources.filter(({ id }) => id !== 'workspace')];
}

function sourceToggles({ text, sources, hidden }) {
  // An explicit empty source list still has the workspace calendar to show or hide.
  if (!sources) return '';
  const toggle = ({ id, name }) => `<button type="button" data-action="source" data-source="${escape(id)}" aria-pressed="${!hidden.has(id)}">${escape(name)}</button>`;
  return `<div class="jini-calendar__sources" role="group" aria-label="${escape(text.show)}">
      ${calendarSources({ sources, text }).map(toggle).join('')}
    </div>`;
}

function panelContent({ text, mode, draftDate, draft, date, current, scope, event, item, canOpen, locale, timeZone }) {
  if (mode === 'host') return hostDetails({ text, item, canOpen, locale, timeZone });
  if (mode === 'choose') return `<aside class="jini-calendar__panel">
    <h3>${escape(text.applyTo)}</h3>
    <button type="button" data-action="occurrence">${escape(text.occurrence)}</button>
    <button type="button" data-action="series">${escape(text.series)}</button>
    <button type="button" data-action="cancel">${escape(text.cancel)}</button></aside>`;
  if (mode === 'new' || mode === 'edit') return editor({ text, day: draftDate ?? date, event: current, scope, draft });
  return event ? details({ text, event, mode, scope, locale, timeZone }) : '';
}

function statusText({ text, pending, truncated, count, hosted }) {
  if (pending) return text.loading;
  if (truncated) return text.limit;
  return count || hosted ? '' : text.empty;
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
function viewNames({ text, locale, labels, translate }) {
  const names = new Intl.DisplayNames(locale ? [locale] : [], { type: 'dateTimeField' });
  const defaults = { day: names.of('day'), week: names.of('weekOfYear'), month: names.of('month'), list: text.list };
  return Object.fromEntries(Object.entries(defaults).map(([view, fallback]) =>
    [view, labels?.[view] ?? translate?.(view) ?? fallback]));
}

const periodNames = { day: 'Day', week: 'Week', month: 'Month', list: 'Month' };

function calendarToolbar({ text, view, heading, pending, names }) {
  // The list navigates by civil month, just like the month grid.
  const period = periodNames[view];
  return `<div class="jini-calendar__toolbar">
      ${navigationButton('prev', escape(text[`previous${period}`]), '‹')}
      ${navigationButton('next', escape(text[`next${period}`]), '›')}
      <button type="button" data-action="today">${escape(text.today)}</button>
      <h2>${escape(heading)}</h2>
      <select aria-label="${escape(text.view)}" data-view="${escape(view)}">
        ${['day', 'week', 'month', 'list'].map((key) => `<option value="${key}" ${view === key ? 'selected' : ''}>${escape(names[key])}</option>`).join('')}
      </select>
      <button type="button" data-action="new" ${pending ? 'disabled' : ''} class="jini-calendar__primary">${escape(text.addButton)}</button>
    </div>`;
}

// A month cell has room for two chips and the overflow button.
const monthLimit = 2;

const markup = (chips) => chips.map(({ html }) => html()).join('');

function monthChips({ text, day, chips }) {
  if (chips.length <= monthLimit) return markup(chips);
  const label = escape(text.more(chips.length - monthLimit));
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

function hourSlots({ text, day, chips }) {
  return `<div class="jini-calendar__allday">${markup(chips.filter(chip => chip.event.allDay))}</div>
    <div class="jini-calendar__timed" tabindex="0" role="group" aria-label="${escape(text.chooseTime(day))}">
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

function dayContent({ text, view, day, chips }) {
  if (view === 'month') return monthChips({ text, day, chips });
  return hourSlots({ text, day, chips });
}

/**
 * Derive workspace kind IDs from the original occurrences before using the displayed times.
 * @param {Pick<import('../lib/types.js').CalendarDisplayOptions, 'hiddenKinds' | 'classifyWorkspaceEvent'> & {
 *   events: import('../lib/types.js').CalendarOccurrence[], wall: ReturnType<typeof wallClock>
 * }} config
 */
function workspaceEntries({ events, wall, hiddenKinds, classifyWorkspaceEvent }) {
  const entries = events.map((event) => displayEvent(event, wall));
  const hiddenKindIds = hiddenKinds?.length ? new Set(hiddenKinds) : undefined;
  if (hiddenKindIds && classifyWorkspaceEvent) {
    entries.forEach((entry, index) => { entry.kindId = classifyWorkspaceEvent(events[index]); });
  }
  return { entries, hiddenKindIds };
}

/**
 * @param {import('../lib/types.js').CalendarDisplayOptions & {
 *   today: string, selected?: string, view?: import('../lib/types.js').CalendarView,
 *   events?: import('../lib/types.js').CalendarOccurrence[], date?: string, pending?: boolean,
 *   mode?: string, scope?: string, master?: import('../lib/types.js').CalendarEvent,
 *   originalStart?: string, draftDate?: string, days?: string[],
 *   draft?: { start: string, end: string, allDay: boolean },
 *   viewLabels?: import('../lib/types.js').CalendarDisplayOptions['viewLabels'],
 *   hostEvents?: import('../lib/types.js').CalendarHostEvent[],
 *   hostSelected?: string, canOpenHost?: boolean, canMoveHost?: boolean,
 *   sources?: import('../lib/types.js').CalendarSource[], hiddenSources?: string[],
 *   messages?: import('../lib/types.js').CalendarDisplayOptions['messages'],
 * }} config
 */
export function renderCalendarFragment({
  today, selected, view = 'month', events = [], timeZone, date = today, locale = calendarLocale(),
  weekStart, pending, truncated, mode, scope, master, originalStart, draftDate, draft, viewLabels, translateView, hostEvents = [], messages,
  hostSelected, canOpenHost, canMoveHost, sources, hiddenSources, hiddenKinds, classifyWorkspaceEvent,
  days = visibleRange({ date, view, timeZone, locale, weekStart }).days,
}) {
  const text = calendarText(locale, messages);
  const wall = wallClock({ timeZone });
  const { entries, hiddenKindIds } = workspaceEntries({ events, wall, hiddenKinds, classifyWorkspaceEvent });
  const selectedIndex = events.findIndex((event) =>
    event.id === selected && (!originalStart || originalStart === event.originalStart));
  const current = entries[selectedIndex];
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const weekdayNarrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const heading = calendarHeading({ locale, view, days, date });
  const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const dayNumber = new Intl.NumberFormat(locale, { useGrouping: false });
  const hidden = new Set(hiddenSources);
  const all = dayChips({ text, entries, hosted: hostEvents, current, pressed: hostSelected, canMove: canMoveHost, wall, hidden, view },
    hiddenKindIds);
  const listDay = new Intl.DateTimeFormat(locale, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
  const cells = days.map((day) => {
    const chips = all.filter(({ event }) => event.start.slice(0, 10) <= day && event.last >= day);
    if (view === 'list') {
      const content = markup(chips);
      return content ? `<li data-day="${escape(day)}"><h3>${escape(listDay.format(new Date(day)))}</h3>${content}</li>` : '';
    }
    const outside = view === 'month' && day.slice(0, 7) !== date.slice(0, 7);
    // Adjacent dates use the same visual rhythm, with their month available on hover.
    const dateTitle = outside ? ` title="${escape(monthDay.format(new Date(day)))}"` : '';
    const number = escape(dayNumber.format(Number(day.slice(8))));
    return `<div class="jini-calendar__day" data-day="${escape(day)}" data-today="${today === day}"
      data-outside="${outside}">
      <button type="button" data-action="new" ${pending ? 'disabled' : ''} data-date="${escape(day)}" aria-label="${escape(text.addEventOn(day))}"${dateTitle}>
        ${weekdayLabel(day, weekday, weekdayNarrow)} <strong>${number}</strong><span class="jini-calendar__add" aria-hidden="true">+</span>
      </button>${dayContent({ text, view, day, chips })}</div>`;
  }).join('');
  const panel = panelContent({ text, mode, draftDate, draft, date, scope, event: events[selectedIndex], locale, timeZone,
    item: hostEvents.find(({ id }) => id === hostSelected), canOpen: canOpenHost,
    current: master && mode === 'edit' ? displayEvent(master, wall) : current });
  const names = viewNames({ text, locale, labels: viewLabels, translate: translateView });
  return `${calendarToolbar({ text, view, heading, pending, names })}
    <div class="jini-calendar__legend">${escape(text.legend(timeZone))}</div>
    ${sourceToggles({ text, sources, hidden })}
    <div role="status">${escape(statusText({ text, pending, truncated, count: events.length, hosted: hostEvents.length }))}</div>
    <div class="jini-calendar__layout">
      ${view === 'list' ? `<ul class="jini-calendar__list">${cells}</ul>`
        : `<div class="jini-calendar__grid" data-view="${escape(view)}">${weekdayHeader(view, days, weekday, weekdayNarrow)}${hourAxis(view, locale)}${cells}</div>`}${panel}
    </div>`;
}
