import { calendarSources } from './fragment.mjs';
import { keepZone, readDraft, shiftDate, toggleAllDay } from './pickers.mjs';
import { hourHeight } from './timeline.mjs';

export function target({ event }) {
  return { eventId: event.id, etag: event.etag, currentTitle: event.title, currentStart: event.start };
}

export function selected(state) {
  return state.events.find((item) =>
    item.id === state.selected && (!state.originalStart || item.originalStart === state.originalStart));
}

function writeTarget(state) {
  const ref = target({ event: state.master ?? selected(state) });
  if (state.scope) ref.scope = state.scope;
  if (state.scope === 'occurrence') ref.occurrenceStart = state.originalStart;
  return ref;
}

// What a form edits, as it was when the form opened: a later change elsewhere is refused at save
// instead of being overwritten.
export function editTarget(state) {
  return { item: state.master ?? selected(state), ref: writeTarget(state) };
}

function reset(state) {
  state.scope = state.intent = state.master = undefined;
  state.mode = state.selected = state.originalStart = state.hostSelected = state.draft = undefined;
  state.openedDay = undefined;
}

// A new event, over the chosen days or times when there are any.
export function openDraft(state, draft) {
  reset(state);
  // "editing" is fresh for every opened form, so a redraw can tell one opening from another.
  Object.assign(state, { mode: 'new', draft, draftDate: draft?.start.slice(0, 10) ?? state.date, editing: {} });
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

function intentChange(state, action) {
  switch (action) {
    case 'edit':
    case 'delete':
      return { intent: action, mode: state.originalStart ? 'choose' : action };
    case 'occurrence':
    case 'series':
      if (state.mode !== 'choose') return;
      return { scope: action, mode: state.intent };
  }
}

function openPanel(state, { action, date, index }) {
  switch (action) {
    case 'select': {
      reset(state);
      const item = state.events[index];
      state.selected = item.id;
      state.originalStart = item.originalStart;
      state.mode = 'details';
      break;
    }
    case 'new':
      // A date is a whole day; the "Add event" button has none and starts with a timed hour.
      openDraft(state, date && { allDay: true, start: date, end: shiftDate({ date, days: 1 }) });
      break;
    default: {
      const change = intentChange(state, action);
      if (!change) return false;
      Object.assign(state, change);
      if (change.mode === 'edit') state.editing = editTarget(state);
    }
  }
  return true;
}

function navigationTarget(state, action) {
  switch (action) {
    case 'prev':
    case 'next':
      return { date: changePeriod(state, action === 'prev' ? -1 : 1) };
    case 'today':
      return { date: state.today };
  }
}

export const isForm = (mode) => mode === 'new' || mode === 'edit';

export const views = ['day', 'week', 'month', 'list'];

/**
 * @param {Omit<import('../lib/types.js').CalendarPageState, 'selection'> & {
 *   selected?: string, originalStart?: string, hostSelected?: string
 * }} state
 * @returns {import('../lib/types.js').CalendarPageState}
 */
export function pageState({ view, date, range, selected, originalStart, hostSelected, hiddenSources, hiddenKinds }) {
  const event = selected ? { eventId: selected, ...(originalStart && { originalStart }) } : undefined;
  return { view, date, range, selection: hostSelected ? { hostId: hostSelected } : event, hiddenSources, hiddenKinds };
}

function showSource({ state, id, visible }) {
  if (![{ id: 'workspace' }, ...(state.sources ?? [])].some((source) => source.id === id)) return false;
  const others = state.hiddenSources.filter((hidden) => hidden !== id);
  state.hiddenSources = visible ? others : [...others, id];
  // A hidden event does not stay open.
  if (!visible && !isForm(state.mode)) reset(state);
  return true;
}

/**
 * @typedef {Pick<import('../lib/types.js').CalendarDisplayOptions, 'kinds' | 'classifyWorkspaceEvent'> & {
 *   hiddenKinds: string[], hostSelected?: string, hostEvents: import('../lib/types.js').CalendarHostEvent[],
 *   mode?: string
 * }} KindState
 */

/** @param {KindState} state */
function selectedKind(state) {
  if (state.hostSelected) return state.hostEvents.find(({ id }) => id === state.hostSelected)?.kindId;
  const event = selected(state);
  return event && state.classifyWorkspaceEvent?.(event);
}

/** @param {{ state: KindState, id: string, visible: boolean }} change */
function showKind({ state, id, visible }) {
  if (!state.kinds?.some(kind => kind.id === id)) return false;
  if (state.hiddenKinds.includes(id) === !visible) return true;
  const others = state.hiddenKinds.filter(hidden => hidden !== id);
  state.hiddenKinds = visible ? others : [...others, id];
  // Closing an item from the hidden kind leaves other selections and open forms alone.
  if (!visible && !isForm(state.mode) && selectedKind(state) === id) reset(state);
  return true;
}

function selectEvent(state, { eventId, originalStart }) {
  const index = state.events.findIndex((item) =>
    item.id === eventId && (!originalStart || item.originalStart === originalStart));
  if (index < 0 || state.hiddenKinds.includes(state.classifyWorkspaceEvent?.(state.events[index]))) return false;
  return openPanel(state, { action: 'select', index });
}

function selectHost(state, id) {
  const item = state.hostEvents.find(item => item.id === id);
  if (!item || state.hiddenKinds.includes(item.kindId)) return false;
  reset(state);
  Object.assign(state, { mode: 'host', hostSelected: id });
  return true;
}

function applySelection(state, selection) {
  if (selection) return selection.hostId ? selectHost(state, selection.hostId) : selectEvent(state, selection);
  reset(state);
  return true;
}

const isDate = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date));

/** @param {string} sourceId @param {string} eventId */
export const sourceEventKey = (sourceId, eventId) => JSON.stringify([sourceId, eventId]);

/** @param {Pick<import('../lib/types.js').CalendarPageController, 'setView' | 'goTo' | 'previous' | 'next' | 'today' | 'select' | 'setSourceVisible'>} controls
 * @param {import('../lib/types.js').CalendarPageCommand} command */
export function runPageCommand(controls, command) {
  switch (command.action) {
    case 'set_view': return controls.setView(command.view);
    case 'go_to_date': return controls.goTo(command.date);
    case 'previous': return controls.previous();
    case 'next': return controls.next();
    case 'today': return controls.today();
    case 'select_event': return controls.select({ eventId: command.eventId, originalStart: command.originalStart });
    case 'select_host_item': {
      const { hostId, sourceId } = command;
      return controls.select({ hostId: sourceId ? sourceEventKey(sourceId, hostId) : hostId });
    }
    case 'set_source_visible': return controls.setSourceVisible(command.sourceId, command.visible);
    default: return false;
  }
}

// What a host or an assistant can ask of the page. Each resolves to true once the result is drawn, or
// to false if the page could not take the request.
export function controller({ state, draw, refresh, saving, removed }) {
  const blocked = () => saving() || removed();
  // Unlike a click, a request from outside keeps a form somebody is filling in.
  async function show(change) {
    if (blocked()) return false;
    if (!isForm(state.mode)) reset(state);
    Object.assign(state, change);
    return (await refresh(true)) !== undefined;
  }
  const step = (by) => show({ date: changePeriod(state, by) });
  return {
    state: () => pageState(state),
    setView: async (view) => views.includes(view) && show({ view }),
    goTo: async (date) => isDate(date) && show({ date }),
    previous: () => step(-1),
    next: () => step(1),
    today: () => show({ date: state.today }),
    async setSourceVisible(id, visible) {
      if (blocked() || !showSource({ state, id, visible })) return false;
      return draw(() => state.hiddenSources.includes(id) === !visible);
    },
    async setKindVisible(/** @type {string} */ id, /** @type {boolean} */ visible) {
      if (blocked() || !showKind({ state, id, visible })) return false;
      return draw(() => state.hiddenKinds.includes(id) === !visible);
    },
    async select(selection) {
      if (blocked() || isForm(state.mode) || !applySelection(state, selection)) return false;
      const { selected, originalStart, hostSelected } = state;
      return draw(() => state.selected === selected && state.originalStart === originalStart && state.hostSelected === hostSelected);
    },
  };
}

function cardId(state, { index, host }) {
  if (index !== undefined) return state.events[index]?.id;
  if (host !== undefined) return state.hostEvents[host]?.id;
}

// A source's colour is set here because a page's security policy refuses style attributes.
function paint({ root, state, text }) {
  const colors = new Map(calendarSources({ sources: state.sources, text }).map(({ id, color }) => [id, color]));
  for (const element of root.querySelectorAll('[data-source]')) {
    const color = colors.get(element.dataset.source);
    if (!color) continue;
    element.style.setProperty('--jini-calendar-source', color);
    element.dataset.colored = '';
  }
}

// What the drawn markup cannot carry: source colours, then the host's own attributes on every
// control and card.
export function decorate({ root, state, attributes, text }) {
  paint({ root, state, text });
  if (!attributes) return;
  for (const element of root.querySelectorAll('[data-action], select[data-view]')) {
    const { action: control = 'view', date } = element.dataset;
    const selected = element.getAttribute('aria-pressed') === 'true';
    const part = { control, date, id: cardId(state, element.dataset), selected };
    for (const [name, value] of Object.entries(attributes(part) ?? {})) element.setAttribute(name, value);
  }
}

function activeButton(root, element, mode) {
  const button = element.closest('button[data-action]');
  if (!button || !root.contains(button)) return;
  const { action } = button.dataset;
  if (action === 'series' && mode !== 'choose') return;
  if (action === 'confirm-delete' && mode !== 'delete') return;
  return button;
}

// An event opens with the focus on its panel: on a button there, a second Enter would act on the
// event. A delete question starts on the button that keeps the event, and a choice or a form on its
// first control.
function focusPanel(root, mode) {
  const panel = root.querySelector('.jini-calendar__panel');
  if (mode === 'details') return panel?.focus();
  const first = mode === 'delete' ? '[data-action="cancel"]' : 'input, button';
  (panel?.querySelector(first) ?? panel)?.focus();
}

// An event can be drawn on several days, so closing returns to the card that was pressed.
const dayOf = (button) => button.closest('[data-day]')?.dataset.day;

function changePanel({ root, state, render }, button) {
  if (!openPanel(state, button.dataset)) return;
  if (button.dataset.action === 'select') state.openedDay = dayOf(button);
  render();
  focusPanel(root, state.mode);
}

// A new event's form came from the "Add event" button, a date or an hour column.
function draftOpener(draft) {
  if (!draft) return '.jini-calendar__toolbar [data-action="new"]';
  const control = draft.allDay ? 'button[data-action="new"]' : '.jini-calendar__timed';
  return `[data-day="${draft.start.slice(0, 10)}"] ${control}`;
}

// Looked up after the redraw, by the event's own id: a reload can move or remove it.
function cardOpener(root, state, { selected: id, originalStart, hostSelected, openedDay }) {
  const card = hostSelected
    ? `[data-host="${state.hostEvents.findIndex((item) => item.id === hostSelected)}"]`
    : `[data-action="select"][data-index="${state.events.findIndex((item) =>
      item.id === id && (!originalStart || item.originalStart === originalStart))}"]`;
  return root.querySelector(`[data-day="${openedDay}"] ${card}`) ?? root.querySelector(card);
}

// The date and all-day rows of the hour views stay on top of the hours. Focusing one of their
// controls must not scroll the hours to where it would sit if it did not stay there. The page, and
// the all-day row itself, still scroll as far as it takes to show the control, so the hours are put
// back after an ordinary focus rather than all scrolling being prevented. During the focus the hours
// are at their top: a browser asked to show such a control scrolls the hours first and takes the
// control to move with them, so it would move the page too little, or not at all. All in one task,
// so nothing is painted in between.
export function focusKeepingHours(element) {
  const column = element?.closest('.jini-calendar__allday, .jini-calendar__day > button')?.closest('[data-day]');
  const timed = column?.querySelector('.jini-calendar__timed');
  const hours = hourHeight(timed) > 0 ? timed.closest('.jini-calendar__grid') : undefined;
  const top = hours?.scrollTop;
  if (hours) hours.scrollTop = 0;
  element?.focus();
  if (hours) hours.scrollTop = top;
}

const unfocused = ({ ownerDocument: { activeElement, body } }) => !activeElement || activeElement === body;

// Holding the page makes it inert, which takes the focus. Returns the function that puts it back in
// the open panel once the answer is on the page, unless the person has focused something else.
function keepFocus(root, state) {
  const held = root.ownerDocument.activeElement;
  return () => {
    if (!unfocused(root)) return;
    if (held && root.contains(held)) held.focus();
    else focusPanel(root, state.mode);
  };
}

// Remembers what the open panel came from. The returned function puts the focus back there once the
// panel is gone, unless the person has focused something else.
function focusReturn(root, state) {
  const from = { ...state };
  return () => {
    if (!unfocused(root)) return;
    const opener = from.mode === 'new'
      ? root.querySelector(draftOpener(from.draft))
      : cardOpener(root, state, from);
    // Without it, as after a delete, the view list is safe: Enter there changes nothing.
    focusKeepingHours(opener ?? root.querySelector('.jini-calendar__toolbar select'));
  };
}

const controls = (root) => [...root.querySelectorAll('button, select, [tabindex]')];

function closePanel({ root, state, render }) {
  const panel = root.querySelector('.jini-calendar__panel');
  const focused = root.ownerDocument.activeElement;
  // The panel is drawn last, so the other controls keep their places when it goes.
  const place = panel?.contains(focused) ? -1 : controls(root).indexOf(focused);
  const restore = focusReturn(root, state);
  reset(state);
  render();
  if (place >= 0) focusKeepingHours(controls(root)[place]);
  else restore();
}

// The actions that do more than change the panel.
const commands = {
  series(context, button) {
    if (context.state.intent === 'edit') {
      const giveBack = keepFocus(context.root, context.state);
      return context.editSeries().then(giveBack);
    }
    openPanel(context.state, button.dataset);
    context.render();
    focusPanel(context.root, context.state.mode);
  },
  cancel: closePanel,
  'confirm-delete': (context) => saveAndClose(context, 'calendar_delete_event', writeTarget(context.state)),
  'host-open': ({ state, host }) => host.openHostEvent?.(state.hostSelected),
  source({ root, state, render }, button) {
    const id = button.dataset.source;
    showSource({ state, id, visible: state.hiddenSources.includes(id) });
    render();
    [...root.querySelectorAll('[data-action="source"]')].find((toggle) => toggle.dataset.source === id)?.focus();
  },
};

// A press that belongs to the one that asked a delete question cannot answer it: the second click of a
// double click lands on whatever was drawn under the pointer. Keys and assistive activation carry no
// click count, and a held key is already ignored. A browser may restart the count when the element
// under the pointer changes, so the time since the last such press is checked too.
const doubleClickTime = 500;

function sameGesture({ detail, timeStamp }, askedAt) {
  return detail > 0 && (detail > 1 || timeStamp - askedAt < doubleClickTime);
}

// The resize handle lies over part of its card, so a click on it is a click on the card.
const cardOf = (element) => element.closest('[data-resize]')?.previousElementSibling ?? element;

function activate(context, event) {
  const { root, state } = context;
  const button = activeButton(root, cardOf(event.target), state.mode);
  if (!button) return;
  const { action } = button.dataset;
  if (action === 'confirm-delete' && sameGesture(event, state.askedAt)) {
    // A run of quick clicks stays one gesture until it pauses.
    state.askedAt = event.timeStamp;
    return;
  }
  if (action === 'day') state.view = 'day';
  const destination = action === 'day' ? { date: button.dataset.date } : navigationTarget(state, action);
  if (destination) return navigate(context, destination.date);
  const command = Object.hasOwn(commands, action) ? commands[action] : changePanel;
  const asked = state.mode === 'delete';
  command(context, button);
  if (!asked && state.mode === 'delete') state.askedAt = event.timeStamp;
}

// An item with something to show opens in the panel; the others go straight to the host.
function openHost({ root, state, host, render }, button) {
  if (!button) return;
  const item = state.hostEvents[button.dataset.host];
  if (!(item.details || item.note || item.actionLabel)) return host.openHostEvent?.(item.id);
  reset(state);
  Object.assign(state, { mode: 'host', hostSelected: item.id, openedDay: dayOf(button) });
  render();
  root.querySelector('.jini-calendar__panel')?.focus();
}

// A saved change closes the panel, so the focus goes back to what opened it. A refused one can leave
// the panel open, and the focus stays in it.
function saveAndClose({ root, state, save }, name, input) {
  const restore = focusReturn(root, state);
  const giveBack = keepFocus(root, state);
  return save(name, input, () => (state.mode ? giveBack() : restore()));
}

function submit(context, form) {
  const { state, notify } = context;
  const draft = readDraft({ form, timeZone: state.timeZone });
  if (draft.error) return notify(draft.error);
  if (state.mode === 'new') return saveAndClose(context, 'calendar_create_event', draft);
  if (state.mode !== 'edit') return;
  const { item, ref } = state.editing;
  // Preserve offsets, fractions and zone metadata on a text-only edit.
  const { start, end } = form.elements;
  if (start.value === start.defaultValue && end.value === end.defaultValue) {
    delete draft.start;
    delete draft.end;
    delete draft.timeZone;
  }
  const changes = keepZone({ patch: draft, own: item.timeZone, timeZone: state.timeZone });
  if (changes.error) return notify(changes.error);
  saveAndClose(context, 'calendar_update_event', { ...ref, ...changes });
}

export function bindActions(context) {
  const { listen, state } = context;
  listen('click', (event) => activate(context, event));
  listen('click', (event) => openHost(context, event.target.closest('button[data-host]')));
  listen('keydown', (event) => {
    if (event.key === 'Escape' && state.mode) {
      closePanel(context);
    } else if (!event.defaultPrevented && event.target.matches('button[data-action]') && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      if (!event.repeat) event.target.click();
    }
  });

  listen('change', ({ target: control }) => {
    if (control.matches('select[data-view]')) {
      state.view = control.value;
      navigate(context, state.date);
    } else if (control.name === 'allDay') {
      toggleAllDay({ form: control.form });
      // Only a whole-day end is the day after the last one.
      control.form.querySelector('[data-end-label]').textContent = control.checked ? context.text.end : context.text.endTimed;
    }
  });

  listen('submit', (event) => {
    event.preventDefault();
    submit(context, event.target);
  });
}
