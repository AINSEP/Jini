import { target } from './actions.mjs';
import { shiftDate, wallClock } from './pickers.mjs';

// A drop on an hour row also changes the hour, keeping the minutes.
function movedTime({ start, hour, allDay }) {
  const time = start.slice(10);
  return allDay || hour === undefined ? time : `T${hour.padStart(2, '0')}${time.slice(3)}`;
}

// The day and hour a card was dropped on; the month view has no hours.
function dropCell(event) {
  return {
    day: event.target.closest('[data-day]')?.dataset.day,
    hour: event.target.closest('[data-hour]')?.dataset.hour,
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
    source = { handle, item: state.events[index ?? resize], resizing: resize !== undefined };
    event.dataTransfer?.setData('text/plain', 'Calendar event');
  });
  listen('dragend', () => { source = undefined; });
  listen('dragover', (event) => {
    if (source && event.target.closest('[data-day]')) event.preventDefault();
  });
  listen('drop', (event) => {
    const { day, hour } = dropCell(event);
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
