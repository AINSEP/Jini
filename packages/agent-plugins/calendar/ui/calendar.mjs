import { bindActions } from './actions.mjs';
import { refusal } from './copy.mjs';
import { bindDrag } from './drag.mjs';
import { renderCalendarFragment } from './fragment.mjs';
import { calendarLocale, localeWeekStart, visibleRange, wallClock } from './pickers.mjs';

export function mountCalendar(
  { root, invoke, page },
  /** @type {import('../lib/types.js').CalendarDisplayOptions} */ {
    timeZone = page?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale = calendarLocale(),
    weekStart = localeWeekStart(locale),
    viewLabels,
  } = {},
) {
  const today = root.dataset.today || wallClock({ timeZone })(Date.now()).slice(0, 10);
  const view = ['day', 'week', 'month', 'list'].includes(root.dataset.view) ? root.dataset.view : 'month';
  const state = { timeZone, locale, weekStart, viewLabels, today, date: today, selected: root.dataset.selected, view, events: [] };
  const listeners = new root.ownerDocument.defaultView.AbortController();
  function render() {
    Object.assign(root.dataset, { view: state.view, today, selected: state.selected ?? '' });
    const focused = root.ownerDocument.activeElement;
    const toolbar = root.querySelector('.jini-calendar__toolbar');
    const position = toolbar?.contains(focused) ? [...toolbar.children].indexOf(focused) : -1;
    root.innerHTML = renderCalendarFragment(state);
    if (position >= 0) root.querySelector('.jini-calendar__toolbar').children[position]?.focus();
  }

  function notify(code) {
    root.querySelector('[role="status"]').textContent = refusal({ code });
  }

  const transport = requests({ root, listeners, state, invoke, render, notify });

  function listen(type, handler) {
    root.addEventListener(type, (event) => {
      if (!transport.saving()) handler(event);
    }, { signal: listeners.signal });
  }

  const context = { root, listen, state, render, notify, ...transport };
  bindActions(context);
  bindDrag(context);
  return { ready: transport.refresh(), refresh: transport.refresh, destroy: transport.destroy };
}

async function listEvents(invoke, range) {
  try {
    const result = await invoke('calendar_list_events', { range, limit: 200 });
    if (result?.error || !Array.isArray(result?.events)) {
      return { error: result?.error || 'CALENDAR_UNAVAILABLE' };
    }
    return result;
  } catch {
    return { error: 'CALENDAR_UNAVAILABLE' };
  }
}

function requests({ root, listeners, state, invoke, render, notify }) {
  let revision = 0;
  let saving = false;

  async function refresh() {
    if (listeners.signal.aborted || saving) return;
    const request = ++revision;
    const { days, range } = visibleRange(state);
    Object.assign(state, { days, events: [], mode: undefined, master: undefined, scope: undefined, pending: true });
    render();
    const result = await listEvents(invoke, range);
    // Navigation can overtake an earlier response, even if the bridge cannot cancel it.
    if (request !== revision) return;
    state.pending = false;
    if (!result.error) state.events = result.events;
    render();
    if (result.error) notify(result.error);
  }

  // An expanded row may have a moved date or title override. Never use it as the series draft.
  async function editSeries() {
    const request = ++revision;
    saving = root.inert = true;
    try {
      const result = await invoke('calendar_get_event', { eventId: state.selected });
      if (request !== revision) return;
      if (!result?.event?.recurrence) return notify(result?.error ?? 'NOT_FOUND');
      Object.assign(state, { master: result.event, scope: 'series', mode: 'edit' });
      render();
    } catch {
      if (request === revision) notify();
    } finally {
      saving = root.inert = false;
    }
  }

  async function save(name, input) {
    if (saving) return;
    saving = true;
    revision++;
    root.inert = true;
    try {
      const result = await invoke(name, input);
      if (listeners.signal.aborted) return;
      if (result.error) return notify(result.error);
      state.selected = result.event?.id;
      state.originalStart = undefined;
    } catch {
      if (!listeners.signal.aborted) notify();
      return;
    } finally {
      saving = false;
      if (!listeners.signal.aborted) root.inert = false;
    }
    await refresh();
  }

  return {
    saving: () => saving, save, editSeries, refresh,
    destroy() {
      revision++;
      listeners.abort();
      root.inert = false;
    },
  };
}
