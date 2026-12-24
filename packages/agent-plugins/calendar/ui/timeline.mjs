// Time layout for the day and week views. The fragment carries positions as data attributes and
// this module applies them through the CSSOM, which a CSP that refuses style attributes allows.

// Shorter events are drawn this long: half an hour is 1.5rem (24px), tall enough to click. Events
// whose drawn boxes would cover each other stand side by side.
export const shortestMinutes = 30;
const dayMinutes = 24 * 60;

const minuteOf = (wall) => Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16));

/**
 * The part of a timed event drawn in one day's column, in minutes from the top of the column.
 * `start` and `end` are wall-clock strings and `minutes` is the elapsed length. An event without a
 * usable end or length is drawn at the shortest height.
 */
export function daySpan({ start, end, minutes }, day) {
  const until = end ?? start;
  const from = start.slice(0, 10) < day ? 0 : minuteOf(start);
  let to = until.slice(0, 10) > day ? dayMinutes : minuteOf(until);
  // When clocks go back, an event can end at an earlier wall time than it started.
  if (start.slice(0, 10) === day && (to <= from || until < start)) to = from + (Math.round(minutes) || 0);
  const top = Math.min(from, dayMinutes - shortestMinutes);
  return { start: top, end: Math.min(dayMinutes, Math.max(to, top + shortestMinutes)) };
}

const overlapping = (a, b) => a.start < b.end && b.start < a.end;

// Events that overlap, directly or through others, share one set of equal columns.
function placeGroup(group) {
  const columns = [];
  const placed = group.map((span) => {
    let column = columns.findIndex((items) => !items.some((item) => overlapping(item, span)));
    if (column < 0) column = columns.push([]) - 1;
    columns[column].push(span);
    return { span, column };
  });
  return placed.map(({ span, column }) => {
    // Widen into the columns to the right that stay free for this event's whole length.
    let width = 1;
    while (column + width < columns.length
      && !columns[column + width].some((item) => overlapping(item, span))) width++;
    return { ...span, column, width, columns: columns.length };
  });
}

/** Spans must be sorted by start. Returns each one with its column, width and column count. */
export function layoutDay(spans) {
  const placed = [];
  let group = [];
  let end = 0;
  for (const span of spans) {
    if (group.length && span.start >= end) {
      placed.push(...placeGroup(group));
      group = [];
      end = 0;
    }
    group.push(span);
    end = Math.max(end, span.end);
  }
  return group.length ? [...placed, ...placeGroup(group)] : placed;
}

// Zero where there is no time scale: no layout engine, or the compact week list that hides the hours.
export function hourHeight(timed) {
  return timed?.querySelector('[data-hour]')?.getBoundingClientRect().height ?? 0;
}

// Every day keeps a readable width, and one with side-by-side events room for each; the grid
// scrolls sideways if it must.
function track(day) {
  const columns = Math.max(1, ...[...day.querySelectorAll('[data-columns]')].map((item) => Number(item.dataset.columns)));
  return `minmax(${Math.max(6, columns * 5)}rem, 1fr)`;
}

/** The day or week grid of a rendered fragment; other views have none. */
export function timeGrid(root) {
  return root.querySelector('.jini-calendar__grid:is([data-view="day"], [data-view="week"])');
}

// The date row and all-day events stay above the hours while they scroll.
export function measureHead(grid) {
  const weekdays = grid.dataset.view === 'week' ? grid.querySelector('.jini-calendar__weekdays') : null;
  const top = weekdays?.offsetHeight ?? 0;
  const date = grid.querySelector('.jini-calendar__day > button')?.offsetHeight ?? 0;
  const allDay = grid.querySelector('.jini-calendar__allday')?.offsetHeight ?? 0;
  grid.style.setProperty('--jini-calendar-head', `${top}px`);
  grid.style.setProperty('--jini-calendar-date', `${date}px`);
  grid.style.scrollPaddingBlockStart = `${top + date + allDay}px`;
}

/** Position the timed events of a rendered day or week fragment. Other views are left alone. */
export function placeTimeline(root) {
  const grid = timeGrid(root);
  if (!grid) return;
  for (const entry of grid.querySelectorAll('.jini-calendar__entry[data-start]')) {
    for (const key of ['start', 'end', 'column', 'width', 'columns']) {
      entry.style.setProperty(`--jini-calendar-${key}`, entry.dataset[key]);
    }
    entry.dataset.placed = '';
  }
  const tracks = [...grid.querySelectorAll('.jini-calendar__day')].map(track);
  grid.style.setProperty('--jini-calendar-tracks', tracks.join(' '));
  measureHead(grid);
  clampTitles(grid);
}

// An ellipsis needs a line count, which depends on the card's height and the font, so it is measured.
// Without layout nothing is set and the titles are only cut off.
export function clampTitles(grid) {
  const view = grid.ownerDocument.defaultView;
  for (const label of grid.querySelectorAll('.jini-calendar__timed > .jini-calendar__entry:not([data-short]) .jini-calendar__label')) {
    const card = label.parentElement;
    const { paddingBlockStart, paddingBlockEnd } = view.getComputedStyle(card);
    const room = card.clientHeight - parseFloat(paddingBlockStart) - parseFloat(paddingBlockEnd);
    const lines = Math.floor(room / parseFloat(view.getComputedStyle(label).lineHeight));
    if (lines > 0) label.style.setProperty('--jini-calendar-lines', String(lines));
  }
}

/** Draw or move the current-time line. `now` is a wall-clock string in the calendar's zone. */
export function markNow(root, now) {
  let line = root.querySelector('.jini-calendar__now');
  const column = root.querySelector(`.jini-calendar__day[data-day="${now.slice(0, 10)}"] .jini-calendar__timed`);
  if (!column) return line?.remove();
  if (!line) {
    line = root.ownerDocument.createElement('div');
    line.className = 'jini-calendar__now';
    line.setAttribute('aria-hidden', 'true');
  }
  if (line.parentElement !== column) column.append(line);
  line.style.setProperty('--jini-calendar-start', String(minuteOf(now)));
}

// A newly shown range starts near the present, else at its first event, else at the working morning.
function openingMinute(grid, now) {
  if (grid.querySelector(`.jini-calendar__day[data-day="${now.slice(0, 10)}"]`)) return minuteOf(now) - 60;
  const starts = [...grid.querySelectorAll('.jini-calendar__entry[data-start]')].map((item) => Number(item.dataset.start));
  return starts.length ? Math.min(...starts) : 8 * 60;
}

/** Returns false, leaving the grid alone, while there is no time scale to scroll. */
export function scrollToOpening(grid, now) {
  const height = hourHeight(grid.querySelector('.jini-calendar__timed'));
  if (!height) return false;
  grid.scrollTop = Math.max(0, openingMinute(grid, now)) / 60 * height;
  return true;
}
