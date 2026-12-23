import { target } from './actions.mjs';
import { shiftDate, wallClock } from './pickers.mjs';
import { hourHeight } from './timeline.mjs';

// A drop on an hour row also changes the hour, keeping the minutes.
function movedTime({ start, hour, allDay }) {
  const time = start.slice(10);
  return allDay || hour === undefined ? time : `T${hour.padStart(2, '0')}${time.slice(3)}`;
}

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

// How far below its first hour a card was picked up, so that moving it does not jump.
function grabbedHours(event) {
  const card = event.target.closest('[data-start]');
  if (!card || !(hourHeight(card.parentElement) > 0)) return 0;
  return hourAt(event) - Math.floor(card.dataset.start / 60);
}

// The day and hour a card was dropped on; the month view has no hours.
function dropCell(event, grabbed) {
  const at = hourAt(event);
  return {
    day: event.target.closest('[data-day]')?.dataset.day,
    hour: at === undefined ? undefined : String(Math.min(23, Math.max(0, at - grabbed))),
  };
}

export function bindDrag({ listen, state, save, notify }) {
  const wall = wallClock({ timeZone: state.timeZone });
  let source;

  // Keep the card in its original cell until the host confirms the update.
  listen('dragstart', (event) => {
    const handle = event.target.closest('[draggable="true"]');
    if (!handle || state.mode === 'new' || state.mode === 'edit') return event.preventDefault();
    const { index, resize } = handle.dataset;
    source = { handle, item: state.events[index ?? resize], resizing: resize !== undefined, grabbed: grabbedHours(event) };
    event.dataTransfer?.setData('text/plain', 'Calendar event');
  });
  listen('dragend', () => { source = undefined; });
  listen('dragover', (event) => {
    if (source && event.target.closest('[data-day]')) event.preventDefault();
  });
  listen('drop', (event) => {
    const { day, hour } = dropCell(event, source?.grabbed);
    if (!day || !source?.handle.isConnected) return;
    event.preventDefault();
    const { item, resizing } = source;
    source = undefined;
    const patch = target({ event: item });
    const start = item.allDay ? item.start : wall(item.start);
    if (resizing) {
      patch.end = item.allDay ? shiftDate({ date: day, days: 1 }) : day + wall(item.end).slice(10);
      if (patch.end <= start) return notify('INVALID_SPAN');
    } else {
      patch.start = day + movedTime({ start, hour, allDay: item.allDay });
    }
    if (!item.allDay) patch.timeZone = state.timeZone;
    save('calendar_update_event', patch);
  });
}
