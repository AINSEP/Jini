import { readDraft, shiftDate, toggleAllDay } from './pickers.mjs';

export function target({ event }) {
  return { eventId: event.id, etag: event.etag };
}

function selected(state) {
  return state.events.find((item) =>
    item.id === state.selected && (!state.originalStart || item.originalStart === state.originalStart));
}

function reset(state) {
  state.mode = state.selected = state.originalStart = undefined;
}

function navigate({ state, refresh }, date) {
  reset(state);
  state.date = date;
  refresh();
}

function changePeriod({ view, date }, step) {
  const delta = view === 'month' || view === 'list' ? { months: step } : { days: view === 'week' ? step * 7 : step };
  return shiftDate({ date, ...delta });
}

function openPanel(state, { action, date, index }) {
  switch (action) {
    case 'select': {
      const item = state.events[index];
      state.selected = item.id;
      state.originalStart = item.originalStart;
      state.mode = 'details';
      break;
    }
    case 'new':
      reset(state);
      state.mode = 'new';
      state.draftDate = date ?? state.date;
      break;
    case 'edit':
    case 'delete':
      state.mode = action;
      break;
    case 'cancel':
      reset(state);
      break;
    default:
      return false;
  }
  return true;
}

function activate(context, element) {
  const { root, state, save, render } = context;
  const button = element.closest('button[data-action]');
  if (!button || !root.contains(button)) return;
  const { action } = button.dataset;
  switch (action) {
    case 'prev':
    case 'next':
      return navigate(context, changePeriod(state, action === 'prev' ? -1 : 1));
    case 'today':
      return navigate(context, state.today);
    case 'confirm-delete':
      return save('calendar_delete_event', target({ event: selected(state) }));
    default:
      if (!openPanel(state, button.dataset)) return;
      render();
      root.querySelector('.jini-calendar__panel :is(input, button)')?.focus();
  }
}

function submit({ state, save, notify }, form) {
  const draft = readDraft({ form, timeZone: state.timeZone });
  if (draft.error) return notify(draft.error);
  if (state.mode === 'new') return save('calendar_create_event', draft);
  if (state.mode !== 'edit') return;
  // Preserve offsets, fractions and zone metadata on a text-only edit.
  const { start, end } = form.elements;
  if (start.value === start.defaultValue && end.value === end.defaultValue) {
    delete draft.start;
    delete draft.end;
    delete draft.timeZone;
  }
  save('calendar_update_event', { ...target({ event: selected(state) }), ...draft });
}

export function bindActions(context) {
  const { listen, state, render } = context;
  listen('click', (event) => activate(context, event.target));
  listen('keydown', (event) => {
    if (event.key === 'Escape' && state.mode) {
      reset(state);
      render();
    } else if (event.target.matches('button[data-action]') && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      if (!event.repeat) event.target.click();
    }
  });

  listen('change', ({ target: control }) => {
    if (control.matches('select[data-view]')) {
      state.view = control.value;
      navigate(context, state.date);
    } else if (control.name === 'allDay') toggleAllDay({ form: control.form });
  });

  listen('submit', (event) => {
    event.preventDefault();
    submit(context, event.target);
  });
}
