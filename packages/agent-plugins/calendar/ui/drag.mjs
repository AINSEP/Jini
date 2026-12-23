import { target } from './actions.mjs';
import { instantOf, keepZone, shiftDate, wallClock } from './pickers.mjs';
import { hourHeight } from './timeline.mjs';

const hourMs = 3_600_000;

// Cards cover the hour cells, so the hour comes from the pointer's height in the column. The compact
// week list has no time scale: there a card stands for its own start hour.
function hourAt(event) {
  const timed = event.target.closest('.jini-calendar__timed');
  const height = hourHeight(timed);
  if (height > 0) return Math.floor((event.clientY - timed.getBoundingClientRect().top) / height);
  const start = event.target.closest('[data-start]')?.dataset.start;
  if (start !== undefined) return Math.floor(start / 60);
  const hour = event.target.closest('[data-hour]')?.dataset.hour;
  return hour === undefined ? undefined : Number(hour);
}

// The day and hour under the pointer; the month view has no hours.
function dropCell(event) {
  return { day: event.target.closest('[data-day]')?.dataset.day, hour: hourAt(event) };
}

// Where a card was picked up. The hour matters only on a time scale.
function grabPoint(event) {
  const card = event.target.closest('[data-start]');
  const scaled = card && hourHeight(card.parentElement) > 0;
  return { day: event.target.closest('[data-day]')?.dataset.day, hour: scaled ? hourAt(event) : undefined };
}

// A card can be picked up on any day or hour that it covers, so the event moves by the distance
// dragged. Without a time scale at pick-up, a drop on a timed card names the hour itself.
function movedStart({ start, allDay, grab, day, hour }) {
  const days = (Date.parse(day) - Date.parse(grab.day)) / (24 * hourMs);
  const date = shiftDate({ date: start.slice(0, 10), days });
  if (allDay) return date;
  const moved = date + start.slice(10);
  if (hour === undefined) return moved;
  if (grab.hour === undefined) return `${date}T${String(hour).padStart(2, '0')}${start.slice(13)}`;
  return new Date(Date.parse(`${moved}Z`) + (hour - grab.hour) * hourMs).toISOString().slice(0, 19);
}

export function bindDrag({ listen, state, save, moveHost, notify, text }) {
  const wall = wallClock({ timeZone: state.timeZone });
  let source;

  function moveHosted({ item, grab, day, hour }) {
    const start = item.allDay ? item.start : wall(item.start);
    const moved = movedStart({ start, allDay: item.allDay, grab, day, hour });
    const { instant, error } = item.allDay ? { instant: moved } : instantOf(moved, wall);
    if (error) return notify(error);
    if (moved !== start) moveHost(item.id, { start: instant });
  }

  function moveOwn({ item, resizing, grab, day, hour }) {
    const patch = target({ event: item });
    const start = item.allDay ? item.start : wall(item.start);
    if (resizing) {
      patch.end = item.allDay ? shiftDate({ date: day, days: 1 }) : day + wall(item.end).slice(10);
      if (patch.end <= start) return notify('INVALID_SPAN');
    } else {
      patch.start = movedStart({ start, allDay: item.allDay, grab, day, hour });
    }
    if (!item.allDay) patch.timeZone = state.timeZone;
    const changes = keepZone({ patch, own: item.timeZone, timeZone: state.timeZone });
    if (changes.error) return notify(changes.error);
    save('calendar_update_event', changes);
  }

  // Keep the card in its original cell until the host confirms the update.
  listen('dragstart', (event) => {
    const handle = event.target.closest('[draggable="true"]');
    if (!handle || state.mode === 'new' || state.mode === 'edit') return event.preventDefault();
    const { index, resize, host } = handle.dataset;
    const item = host === undefined ? state.events[index ?? resize] : state.hostEvents[host];
    source = { handle, item, hosted: host !== undefined, resizing: resize !== undefined, grab: grabPoint(event) };
    event.dataTransfer?.setData('text/plain', text.dragged);
  });
  listen('dragend', () => { source = undefined; });
  listen('dragover', (event) => {
    if (source && event.target.closest('[data-day]')) event.preventDefault();
  });
  listen('drop', (event) => {
    const { day, hour } = dropCell(event);
    if (!day || !source?.handle.isConnected) return;
    event.preventDefault();
    const dropped = { ...source, day, hour };
    source = undefined;
    const move = dropped.hosted ? moveHosted : moveOwn;
    move(dropped);
  });
}
