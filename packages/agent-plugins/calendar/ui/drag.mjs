import { focusKeepingHours, isForm, openDraft, selected, target } from './actions.mjs';
import { instantOf, keepZone, shiftDate, wallClock } from './pickers.mjs';
import { hourHeight } from './timeline.mjs';

// Times are chosen, moved and stretched in half hours.
const slot = 30;
const minuteMs = 60_000;
const dayMinutes = 24 * 60;
// Where the keyboard starts in a day's column.
const morning = 9 * 60;

// The wall-clock time `minutes` after a day or a wall-clock time.
const wallAt = (from, minutes) => new Date(Date.parse(from.length > 10 ? `${from}Z` : from) + minutes * minuteMs)
  .toISOString().slice(0, 19);

// Minutes from the top of a column to the pointer; nothing without a time scale. A press is reported
// to a fraction of a pixel and a drag in whole ones, so both are read in whole pixels.
function minutesDown(timed, event) {
  const height = hourHeight(timed);
  if (height > 0) return (Math.floor(event.clientY) - timed.getBoundingClientRect().top) / height * 60;
}

const toSlot = (minutes) => Math.min(dayMinutes - slot, Math.max(0, Math.floor(minutes / slot) * slot));

// Cards cover the hour cells, so the time comes from the pointer's height in the column. The compact
// week list has no time scale: there a card stands for its own start hour.
function minuteAt(event) {
  const exact = minutesDown(event.target.closest('.jini-calendar__timed'), event);
  if (exact !== undefined) return toSlot(exact);
  const start = event.target.closest('[data-start]')?.dataset.start;
  if (start !== undefined) return Math.floor(start / 60) * 60;
  const hour = event.target.closest('[data-hour]')?.dataset.hour;
  return hour === undefined ? undefined : hour * 60;
}

// The day and time under the pointer; the month view has no times. `exact` is the pointer's own
// minute, not rounded to a slot, for measuring how far a dragged end has moved.
function dropCell(event) {
  const exact = minutesDown(event.target.closest('.jini-calendar__timed'), event);
  return { day: event.target.closest('[data-day]')?.dataset.day, minute: minuteAt(event), exact };
}

// Where a card was picked up. The time matters only on a time scale.
function grabPoint(event) {
  const card = event.target.closest('[data-start]');
  const day = event.target.closest('[data-day]')?.dataset.day;
  if (!card || !(hourHeight(card.parentElement) > 0)) return { day };
  return { day, minute: minuteAt(event), exact: minutesDown(card.parentElement, event) };
}

// A card can be picked up on any day or hour that it covers, so the event moves by the distance
// dragged. Without a time scale at pick-up, a drop on a timed card names the hour itself.
function movedStart({ start, allDay, grab, day, minute }) {
  const days = (Date.parse(day) - Date.parse(grab.day)) / (dayMinutes * minuteMs);
  const date = shiftDate({ date: start.slice(0, 10), days });
  if (allDay) return date;
  const moved = date + start.slice(10);
  if (minute === undefined) return moved;
  if (grab.minute === undefined) return `${date}T${String(Math.floor(minute / 60)).padStart(2, '0')}${start.slice(13)}`;
  return wallAt(moved, minute - grab.minute);
}

// An end picked up on a time scale is dropped on one: the date and all-day rows set no time.
const takesEnd = (grab, { day, exact }) =>
  day !== undefined && (grab.exact === undefined || exact !== undefined);

// The half-hour line nearest to a wall-clock time moved by `moved` minutes. Half way goes the way
// the pointer went.
function nearestLine(from, moved) {
  const way = Math.sign(moved);
  const lines = (Date.parse(`${from}Z`) / minuteMs + moved) / slot;
  return wallAt('1970-01-01', way * Math.round(way * lines) * slot);
}

// The new end for a dragged handle, or nothing where it stays as it is. It follows how far the
// pointer has moved since the grab, not what is under it, so a slip of less than half a step changes
// nothing. The preview and the drop both use this.
function draggedEnd(drag, wall) {
  const { item, grab, day, exact } = drag;
  if (!takesEnd(grab, drag)) return;
  const days = (Date.parse(day) - Date.parse(grab.day)) / (dayMinutes * minuteMs);
  if (item.allDay) return days ? shiftDate({ date: item.end, days }) : undefined;
  const apart = days * dayMinutes + (grab.exact === undefined ? 0 : exact - grab.exact);
  // Subtracting two readings can leave a distance of exactly 15 minutes a hair short.
  const moved = Math.round(apart * 1000) / 1000;
  if (Math.abs(moved) < slot / 2) return;
  const end = wall(item.end);
  return grab.exact === undefined ? wallAt(end, moved) : nearestLine(end, moved);
}

// Alt and an arrow moves a card by half an hour or a day; with Shift, its end.
const nudges = {
  ArrowUp: { minutes: -slot }, ArrowDown: { minutes: slot },
  ArrowLeft: { days: -1 }, ArrowRight: { days: 1 },
};

function nudged(value, { days = 0, minutes = 0 }, allDay) {
  if (allDay) return shiftDate({ date: value, days });
  return wallAt(value, days * dayMinutes + minutes);
}

// The buttons of an open event that move its end by one step, for a screen that cannot drag.
const endSteps = { 'end-earlier': -1, 'end-later': 1 };

// The drawing after a save replaces the pressed button, which takes the focus again for the next press.
function reopen({ root, render }, action) {
  const said = root.querySelector('[role="status"]').textContent;
  render();
  root.querySelector('[role="status"]').textContent = said;
  root.querySelector(`[data-action="${action}"]`)?.focus();
}

// The end a dragged handle would give, drawn before it is dropped. Without a time scale the days it
// would cover are marked instead.
function resizePreview({ root, text, wall }) {
  let shown = '';
  // Redrawn only when the range changes: dragover fires continually.
  function show(span, resize) {
    const key = span ? `${span.start}/${span.end}` : '';
    if (key === shown) return;
    shown = key;
    // The browser scrolls during a drag; scrolling to the box as well would fight the pointer.
    markPicked(root, span, { text, resize });
  }
  const covered = (start, end) =>
    ({ allDay: true, start: start.slice(0, 10), end: shiftDate({ date: wallAt(end, -1).slice(0, 10), days: 1 }) });
  return {
    clear: () => show(),
    over(source, cell) {
      const { item, handle } = source;
      const start = item.allDay ? item.start : wall(item.start);
      const end = draggedEnd({ ...source, ...cell }, wall);
      if (end === undefined || end <= start) return show();
      // The compact week list has day columns but no hours to draw a block over.
      const scaled = item.allDay || hourHeight(root.querySelector('.jini-calendar__timed')) > 0;
      show(scaled ? { allDay: item.allDay, start, end } : covered(start, end), handle.dataset.resize);
    },
  };
}

// Alt+Left and Alt+Right also go back and forward in the browser. They must not on a card, nor where
// a moved card left the focus, nor while a keyboard move is being saved: the page is inert then and has
// no focus, so it is the document that hears the key. Returns what the moves tell it.
function keepHistoryKeys({ root, signal }) {
  const page = root.ownerDocument;
  let left;
  let saving = false;
  // Somebody who goes on to another control, even back to this one later, has the browser's keys again.
  page.addEventListener('focusin', ({ target }) => {
    if (target !== left) left = undefined;
  }, { signal });
  page.addEventListener('keydown', (event) => {
    if (!event.altKey || !nudges[event.key]?.days) return;
    const { target } = event;
    const card = root.contains(target) && target.matches('button[draggable="true"]');
    if (card || target === left || (saving && target === page.body)) event.preventDefault();
  }, { signal });
  return {
    leftOn(element) { left = element; },
    async whileSaving(save) {
      saving = true;
      try {
        return await save();
      } finally {
        saving = false;
      }
    },
  };
}

// Picking a card or its handle up, drawing the new end while it is held, and dropping it. Returns
// the function that forgets the drag.
function bindPointerDrag({ root, listen, state, text }, { cardItem, local, apply, wall }) {
  const preview = resizePreview({ root, text, wall });
  let source;
  let pressed;

  function finish() {
    delete source?.handle.dataset.dragging;
    source = undefined;
    preview.clear();
  }

  // A browser can report the start of a drag some pixels after the press, so the press is kept.
  listen('pointerdown', (event) => {
    pressed = event.target.closest('[data-resize]') ? grabPoint(event) : undefined;
  });
  // Keep the card in its original cell until the host confirms the update.
  listen('dragstart', (event) => {
    finish();
    // Selected text is dragged by its text node, which has no closest(); its drag is the browser's own.
    const handle = event.target.closest?.('[draggable="true"]');
    if (handle === undefined) return;
    if (!handle || isForm(state.mode)) return event.preventDefault();
    const { resize, host } = handle.dataset;
    const resizing = resize !== undefined;
    source = { handle, item: cardItem(handle.dataset), hosted: host !== undefined, resizing,
      grab: (resizing && pressed) || grabPoint(event) };
    if (resizing) handle.dataset.dragging = '';
    event.dataTransfer?.setData('text/plain', text.dragged);
  });
  listen('dragend', finish);
  function accept(event) {
    if (!source) return;
    const cell = dropCell(event);
    if (!cell.day || (source.resizing && !takesEnd(source.grab, cell))) return preview.clear();
    event.preventDefault();
    if (source.resizing) preview.over(source, cell);
  }
  // Both must accept: until the next dragover, a browser holds a drop refused on an element whose
  // dragenter was not, and loses a drag let go just after crossing into it.
  listen('dragenter', accept);
  listen('dragover', accept);
  // No dragover arrives from outside the calendar, so leaving it is what clears the preview.
  listen('dragleave', (event) => {
    if (!root.contains(event.relatedTarget)) preview.clear();
  });
  listen('drop', (event) => {
    const cell = dropCell(event);
    if (!cell.day || !source?.handle.isConnected) return;
    event.preventDefault();
    const dropped = { ...source, ...cell };
    finish();
    const { item, resizing } = dropped;
    if (!resizing) {
      return apply(dropped, { start: movedStart({ ...dropped, start: local(item, item.start), allDay: item.allDay }) });
    }
    const end = draggedEnd(dropped, wall);
    if (end !== undefined) apply(dropped, { end });
  });
  return finish;
}

function bindMove(context) {
  const { root, listen, state, save, saveStep, saving, removed, moveHost, notify, text } = context;
  const wall = wallClock({ timeZone: state.timeZone });
  const local = (item, value) => item.allDay ? value : wall(value);

  function cardItem({ index, resize, host }) {
    return host === undefined ? state.events[index ?? resize] : state.hostEvents[host];
  }

  function moveHosted(item, start) {
    const { instant, error } = item.allDay ? { instant: start } : instantOf(start, wall);
    if (error) return notify(error);
    if (start !== local(item, item.start)) return moveHost(item.id, { start: instant });
  }

  function moveOwn(item, patch, write) {
    const change = { ...target({ event: item }), ...patch };
    if (!item.allDay) change.timeZone = state.timeZone;
    const changes = keepZone({ patch: change, own: item.timeZone, timeZone: state.timeZone });
    if (changes.error) return notify(changes.error);
    return write('calendar_update_event', changes);
  }

  function apply({ item, hosted }, patch, write = save) {
    if (patch.end !== undefined && patch.end <= local(item, item.start)) return notify('INVALID_SPAN');
    return hosted ? moveHosted(item, patch.start) : moveOwn(item, patch, write);
  }

  const finish = bindPointerDrag(context, { cardItem, local, apply, wall });
  const history = keepHistoryKeys(context);

  function stepEnd(item, action) {
    const step = item.allDay ? { days: endSteps[action] } : { minutes: endSteps[action] * slot };
    return apply({ item, hosted: false }, { end: nudged(local(item, item.end), step, item.allDay) }, saveStep);
  }

  // A removed calendar can show nothing, so presses it could not save are told to the console.
  function reportLost(outcome) {
    const lost = presses.length - (outcome && !outcome.code ? 1 : 0);
    if (!removed() || lost < 1) return;
    const reason = outcome?.code || (outcome ? 'the saved event could not be read back' : 'not possible for the saved event');
    console.warn(`Calendar removed: ${lost} press(es) moving the end of an event were not saved (${reason}).`);
  }

  // Presses of the end buttons, saved one after another, each from what the one before it saved.
  const presses = [];
  async function savePresses() {
    try {
      while (presses.length) {
        const item = selected(state);
        const outcome = item && await stepEnd(item, presses[0]);
        // A step that is not saved drops the presses after it, so its reason shows once.
        if (!outcome?.done) return reportLost(outcome);
        const action = presses.shift();
        if (!removed()) reopen(context, action);
      }
    } finally {
      presses.length = 0;
    }
  }

  listen('click', (event) => {
    const { action } = event.target.closest('button[data-action]')?.dataset ?? {};
    if (!Object.hasOwn(endSteps, action ?? '') || !selected(state)) return;
    // Only a run of presses takes more of them; no other change is queued behind.
    if (!presses.length && saving()) return;
    if (presses.push(action) === 1) savePresses();
  }, { whileSaving: true });

  // A held key is one press, also while a save leaves the other keys to the browser.
  listen('keydown', (event) => {
    const repeated = event.repeat && ['Enter', ' '].includes(event.key);
    if (repeated && Object.hasOwn(endSteps, event.target.dataset.action ?? '')) event.preventDefault();
  }, { whileSaving: true });

  // What the move keys ask of a card, or nothing where that step would change nothing.
  function nudgedMove(card, step, longer) {
    const hosted = card.dataset.host !== undefined;
    // Only an event of the calendar's own has an end to move here.
    if (longer && hosted) return;
    const item = cardItem(card.dataset);
    const edge = longer ? 'end' : 'start';
    const value = local(item, item[edge]);
    const next = nudged(value, step, item.allDay);
    if (next !== value) return { target: { item, hosted }, patch: { [edge]: next } };
  }

  // The card as it is drawn after a move; none if the move took it off the days on show. A host
  // item's place among the others can change, so it is found again by its id.
  function movedCard(card, { item, hosted }) {
    if (card.isConnected) return card;
    if (!hosted) return root.querySelector('.jini-calendar__event[aria-pressed="true"]');
    return root.querySelector(`[data-host="${state.hostEvents.findIndex(({ id }) => id === item.id)}"]`);
  }

  function dateName(value) {
    const format = new Intl.DateTimeFormat(state.locale,
      { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    return format.format(new Date(value.slice(0, 10)));
  }

  // A refused move leaves the card as it was; a saved one is drawn again. One that left the page hands
  // the focus to the date it was on, and where it went is said.
  function focusMoved(card, { target, patch, day, done }) {
    const moved = movedCard(card, target);
    if (moved) return focusKeepingHours(moved);
    const spot = root.querySelector(`[data-day="${day}"] > button[data-action="new"]`)
      ?? root.querySelector('.jini-calendar__toolbar select');
    focusKeepingHours(spot);
    history.leftOn(spot);
    if (done && patch.start) root.querySelector('[role="status"]').textContent = text.movedTo(dateName(patch.start));
  }

  // The same moves from the keyboard. The card keeps focus, so the keys can be repeated.
  listen('keydown', async (event) => {
    // A browser ends a drag itself on Escape; this also covers one that only sends the key.
    if (event.key === 'Escape') return finish();
    const step = event.altKey && nudges[event.key];
    const card = step && event.target.closest('button[draggable="true"]');
    if (!card || isForm(state.mode)) return;
    event.preventDefault();
    const move = nudgedMove(card, step, event.shiftKey);
    if (!move) return;
    const { day } = card.closest('[data-day]').dataset;
    const done = await history.whileSaving(() => apply(move.target, move.patch));
    focusMoved(card, { ...move, day, done });
  });
}

// The range between two days, or between two half hours, in either order.
function pickedSpan(one, other) {
  const at = ({ day, minute = 0 }) => Date.parse(day) + minute * minuteMs;
  const [from, to] = at(one) <= at(other) ? [one, other] : [other, one];
  if (from.minute === undefined) return { allDay: true, start: from.day, end: shiftDate({ date: to.day, days: 1 }) };
  return { allDay: false, start: wallAt(from.day, from.minute), end: wallAt(to.day, to.minute + slot) };
}

// A stretched event keeps the place its card has among the events beside it. A day it does not
// reach yet, and a new range, take the whole width.
function keepColumn(box, cell, resize) {
  const card = cell.querySelector(`[data-resize="${resize}"]`)?.parentElement;
  if (!card) return;
  for (const key of ['column', 'width', 'columns']) box.style.setProperty(`--jini-calendar-${key}`, card.dataset[key]);
}

// The part of a timed range that falls in one day's column. `edge` is the day and half hour being
// chosen: only that hour is scrolled to, as the other days' boxes reach to midnight.
function drawSlot(cell, span, { text, edge, resize }) {
  const column = cell.querySelector('.jini-calendar__timed');
  const within = (wall) => (Date.parse(`${wall}Z`) - Date.parse(cell.dataset.day)) / minuteMs;
  const start = Math.max(0, within(span.start));
  const end = Math.min(dayMinutes, within(span.end));
  if (!column || end <= start) return;
  const box = cell.ownerDocument.createElement('div');
  box.className = 'jini-calendar__draft';
  box.style.setProperty('--jini-calendar-start', String(start));
  box.style.setProperty('--jini-calendar-end', String(end));
  box.textContent = `${text.clock(span.start)} – ${text.clock(span.end)}`;
  keepColumn(box, cell, resize);
  column.append(box);
  if (edge?.day !== cell.dataset.day) return;
  column.querySelector(`[data-hour="${Math.floor(edge.minute / 60)}"]`).scrollIntoView?.({ block: 'nearest' });
}

// Show the range being chosen, or nothing.
function markPicked(root, span, { text, resize, edge } = {}) {
  for (const box of root.querySelectorAll('.jini-calendar__draft')) box.remove();
  for (const cell of root.querySelectorAll('.jini-calendar__day')) {
    delete cell.dataset.picked;
    if (!span) continue;
    if (!span.allDay) drawSlot(cell, span, { text, edge, resize });
    else if (cell.dataset.day >= span.start && cell.dataset.day < span.end) cell.dataset.picked = '';
  }
}

// The day, and the half hour in a day's column, under the pointer.
function spotAt(event) {
  const day = event.target.closest('[data-day]')?.dataset.day;
  if (!day) return;
  const timed = event.target.closest('.jini-calendar__timed');
  if (!timed) return { day };
  const exact = minutesDown(timed, event);
  if (exact !== undefined) return { day, minute: toSlot(exact) };
}

const alike = (one, other) => other !== undefined && (one.minute === undefined) === (other.minute === undefined);

const typedIn = (root) => [...root.querySelectorAll('.jini-calendar__panel :is(input, textarea)')]
  .some((control) => control.value !== control.defaultValue || control.checked !== control.defaultChecked);

// A drag starts on empty space or a date, not on a card, and never over a form somebody has typed in.
function pickable(event, { root, state }) {
  if (event.button !== 0 || state.pending || (isForm(state.mode) && typedIn(root))) return false;
  return !event.target.closest('.jini-calendar__entry, .jini-calendar__more, button:not([data-date])');
}

// A date button takes Shift and arrows; a day's column takes arrows, with Shift to stretch.
function columnStep(cursor, day, { key, shiftKey }) {
  const step = { ArrowUp: -slot, ArrowDown: slot }[key];
  if (!step) return;
  const first = { day, minute: morning };
  if (!cursor) return { from: first, to: first };
  const to = { day, minute: toSlot(cursor.to.minute + step) };
  return { from: shiftKey ? cursor.from : to, to };
}

function dateStep(cursor, day, { key, shiftKey }) {
  const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[key];
  if (!days || !shiftKey) return;
  const to = { day: shiftDate({ date: cursor?.to.day ?? day, days }) };
  return { from: cursor?.from ?? { day }, to };
}

// What Enter opens: the chosen range, or in a column with none chosen, the morning slot.
function chosen(cursor, column, day) {
  if (cursor) return pickedSpan(cursor.from, cursor.to);
  if (column) return pickedSpan({ day, minute: morning }, { day, minute: morning });
}

function bindPick({ root, listen, state, render, text }) {
  let anchor;
  let cursor;
  const clear = () => {
    anchor = cursor = undefined;
    markPicked(root);
  };
  function open(span) {
    clear();
    openDraft(state, span);
    render();
    root.querySelector('.jini-calendar__panel input')?.focus();
  }
  function announce({ start, end, allDay }) {
    const moment = (wall) => allDay ? wall : `${wall.slice(0, 10)} ${text.clock(wall)}`;
    const status = root.querySelector('[role="status"]');
    if (status) status.textContent = `${moment(start)} – ${moment(allDay ? nudged(end, { days: -1 }, true) : end)}`;
  }

  listen('pointerdown', (event) => {
    anchor = pickable(event, { root, state }) ? spotAt(event) : undefined;
  });
  listen('pointermove', (event) => {
    if (!anchor) return;
    // The button was let go outside the calendar.
    if (!event.buttons) return clear();
    const spot = spotAt(event);
    if (alike(anchor, spot)) markPicked(root, pickedSpan(anchor, spot), { text, edge: spot });
  });
  listen('pointercancel', clear);
  listen('pointerup', (event) => {
    const from = anchor;
    if (!from) return;
    const to = spotAt(event);
    clear();
    if (!alike(from, to)) return;
    // A date that was pressed and released in place is a click, which the button handles.
    if (from.minute === undefined && from.day === to.day && event.target.closest('button')) return;
    open(pickedSpan(from, to));
  });

  // The day's hours or date a key is pressed on, with what was chosen there so far.
  function keyedPlace(element) {
    const column = element.matches('.jini-calendar__timed');
    if (!column && !element.matches('button[data-action="new"][data-date]')) return;
    const { day } = element.closest('[data-day]').dataset;
    return { element, column, day, own: cursor?.element === element ? cursor : undefined };
  }

  function openKeyed(event, { own, column, day }) {
    const span = chosen(own, column, day);
    if (!span) return;
    event.preventDefault();
    open(span);
  }

  function stepKeyed(event, { element, own, column, day }) {
    const next = (column ? columnStep : dateStep)(own, day, event);
    if (!next) return;
    event.preventDefault();
    cursor = { element, ...next };
    const span = pickedSpan(next.from, next.to);
    markPicked(root, span, { text, edge: next.to });
    announce(span);
  }

  listen('keydown', (event) => {
    if (event.altKey || isForm(state.mode)) return;
    const place = keyedPlace(event.target);
    if (!place) return;
    if (event.key === 'Escape') return clear();
    if (event.key === 'Enter') return openKeyed(event, place);
    stepKeyed(event, place);
  });
}

/** Choosing, moving and stretching events directly, by pointer or keyboard. */
export function bindDrag(context) {
  bindMove(context);
  bindPick(context);
}
