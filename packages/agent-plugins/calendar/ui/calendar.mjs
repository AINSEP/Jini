import {
  bindActions, controller, decorate, editTarget, isForm, pageState, runPageCommand, sourceEventKey, views,
} from './actions.mjs';
import { calendarText, refusal } from './copy.mjs';
import { bindDrag } from './drag.mjs';
import { renderCalendarFragment } from './fragment.mjs';
import { calendarLocale, localeWeekStart, visibleRange, wallClock } from './pickers.mjs';
import { clampTitles, markNow, measureHead, placeTimeline, scrollToOpening, timeGrid } from './timeline.mjs';

export function mountCalendar(
  { root, invoke, page },
  /** @type {import('../lib/types.js').CalendarDisplayOptions} */ {
    timeZone = page?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale = calendarLocale(),
    weekStart = localeWeekStart(locale),
    viewLabels,
    translateView,
    messages,
    date,
    view,
    selection,
    onChange,
    attributes,
    sources,
    hiddenSources,
    kinds,
    hiddenKinds,
    classifyWorkspaceEvent,
    ...host
  } = {},
) {
  const wall = wallClock({ timeZone });
  // A host that sets data-today keeps it; otherwise today follows the clock past midnight.
  const pinned = Boolean(root.dataset.today);
  const today = root.dataset.today || wall(Date.now()).slice(0, 10);
  const text = calendarText(locale, messages);
  root.setAttribute('aria-label', text.calendar);
  const state = { timeZone, locale, weekStart, viewLabels, translateView, messages, today,
    ...initialPageState({ root, today, date, view, hiddenSources, hiddenKinds }),
    selected: root.dataset.selected, events: [], hostEvents: [], sources, kinds, classifyWorkspaceEvent,
    canOpenHost: Boolean(host.openHostEvent), canMoveHost: Boolean(host.moveHostEvent) };
  const listeners = new root.ownerDocument.defaultView.AbortController();
  // What the open panel shows: a drawing that changes one of these opens, changes or closes it.
  const panel = () => [state.mode, state.editing, state.selected, state.originalStart, state.hostSelected];
  const held = holdWhilePressed({ root, signal: listeners.signal, redraw, panel });
  // The range whose opening scroll position has been set; redraws of it keep the reader's place.
  let shown;
  // False while that position could not be set, as in a calendar mounted in a hidden tab.
  let opened;
  // The opening whose form is on the page.
  let drawn;
  const report = changeReporter(onChange);
  const waitingForDraw = [];
  const finishDraw = (drawn) => {
    for (const finish of waitingForDraw.splice(0)) finish(drawn);
  };
  listeners.signal.addEventListener('abort', () => finishDraw(false), { once: true });

  function render() {
    if (held()) return false;
    const restoreForm = holdForm(root, state.editing === drawn);
    drawn = state.editing;
    Object.assign(root.dataset, { view: state.view, today: state.today, selected: state.selected ?? '' });
    const focused = root.ownerDocument.activeElement;
    const toolbar = root.querySelector('.jini-calendar__toolbar');
    const position = toolbar?.contains(focused) ? [...toolbar.children].indexOf(focused) : -1;
    const previous = root.querySelector('.jini-calendar__grid');
    const offset = previous && { top: previous.scrollTop, left: previous.scrollLeft };
    root.innerHTML = renderCalendarFragment(state);
    restoreForm();
    decorate({ root, state, attributes, text });
    report(state);
    const now = wall(Date.now());
    placeTimeline(root);
    markNow(root, now);
    restoreScroll(offset, now);
    if (position >= 0) root.querySelector('.jini-calendar__toolbar').children[position]?.focus();
    finishDraw(true);
    return true;
  }

  // A controller request waits through a held press and can be overtaken before the redraw.
  async function draw(matches) {
    if (listeners.signal.aborted) return false;
    if (render()) return matches();
    return new Promise(resolve => waitingForDraw.push(drawn => resolve(drawn && matches())));
  }

  // The drawing a press held back. What was focused and said since stays, but a note that a drawing
  // writes itself is left to this one.
  function redraw() {
    const said = root.querySelector('[role="status"]').textContent;
    const focused = root.ownerDocument.activeElement;
    const action = root.contains(focused) ? focused.closest('.jini-calendar__panel [data-action]')?.dataset.action : undefined;
    render();
    if (said && ![text.loading, text.empty, text.limit].includes(said)) root.querySelector('[role="status"]').textContent = said;
    if (action) root.querySelector(`.jini-calendar__panel [data-action="${action}"]`)?.focus();
  }

  function restoreScroll(offset, now) {
    const grid = timeGrid(root);
    const range = grid && `${state.view} ${state.days[0]}`;
    if (grid && range === shown && offset) {
      grid.scrollTop = offset.top;
      grid.scrollLeft = offset.left;
      return;
    }
    if (grid) opened = scrollToOpening(grid, now);
    // Wait for the events before settling: the first one can decide the position.
    shown = state.pending ? undefined : range;
  }

  // Sizes are only known once the calendar is shown, and change with its width.
  function resized() {
    const grid = timeGrid(root);
    if (!grid) return;
    measureHead(grid);
    clampTitles(grid);
    if (!opened) opened = scrollToOpening(grid, wall(Date.now()));
  }

  // Only the line and today's highlight change, so an open form keeps its draft.
  function tick() {
    const now = wall(Date.now());
    if (!pinned && state.today !== now.slice(0, 10)) {
      state.today = root.dataset.today = now.slice(0, 10);
      for (const cell of root.querySelectorAll('.jini-calendar__day')) {
        cell.dataset.today = cell.dataset.day === state.today;
      }
    }
    markNow(root, now);
  }

  function notify(code) {
    // Presses saved after removal can still be refused here, and the host may have emptied the root.
    if (listeners.signal.aborted) return;
    root.querySelector('[role="status"]').textContent = refusal({ code }, text);
  }

  const transport = requests({ root, listeners, state, invoke, host, render, draw, notify, text });

  // Input is ignored while a change is being saved, except by a handler that queues it.
  function listen(type, handler, { whileSaving = false } = {}) {
    root.addEventListener(type, (event) => {
      if (whileSaving || !transport.saving()) handler(event);
    }, { signal: listeners.signal });
  }

  const context = { root, listen, signal: listeners.signal, state, host, render, draw, notify, text, ...transport };
  // Before the other actions: Enter on a date may belong to a range chosen from the keyboard.
  bindDrag(context);
  bindActions(context);
  keepTime({ document: root.ownerDocument, signal: listeners.signal, tick });
  watchSize({ root, signal: listeners.signal, resized });
  const controls = controller(context);
  const firstDraw = transport.refresh(true);
  // The starting selection can only be made once its event is loaded.
  const ready = selection ? firstDraw.then(() => controls.select(selection)) : firstDraw;
  return {
    ...controls,
    ready,
    refresh: async () => (await transport.refresh(true)) ?? false,
    destroy: transport.destroy,
    /** @type {import('../lib/types.js').CalendarPageCommandPort} */
    async executePageCommand({ command, signal }) {
      signal?.throwIfAborted();
      await ready;
      signal?.throwIfAborted();
      return runPageCommand(controls, command);
    },
  };
}

function initialPageState({ root, today, date, view,
  hiddenSources = /** @type {string[]} */ ([]), hiddenKinds = /** @type {string[]} */ ([]) }) {
  const shown = view ?? root.dataset.view;
  return { date: date ?? today, view: views.includes(shown) ? shown : 'month', hiddenSources, hiddenKinds };
}

// Tells the host when the view, date, range or selection differs from what it was last told. The
// call is made after the drawing, so a host that throws does not leave the page half drawn.
function changeReporter(onChange) {
  let told;
  return (state) => {
    if (!onChange) return;
    const next = pageState(state);
    const key = JSON.stringify(next);
    if (key === told) return;
    told = key;
    queueMicrotask(() => onChange(next));
  };
}

// An open form is unsaved work: the same element moves into the redraw, with its text and focus.
// A form opened afresh, on another event or date, starts clean.
function holdForm(root, same) {
  const form = same ? root.querySelector('form.jini-calendar__panel') : null;
  const focused = root.ownerDocument.activeElement;
  return () => {
    const redrawn = root.querySelector('form.jini-calendar__panel');
    if (!form || !redrawn) return;
    redrawn.replaceWith(form);
    if (form.contains(focused)) focused.focus();
  };
}

// A drawing replaces the panel's buttons, and a button replaced between its press and its release is
// never clicked. So one that leaves the same panel open waits while the pointer or Space is down in the
// panel. One that opens, changes or closes it, often at the press's own asking, is made at once, so
// that the focus it is given lands on the new page.
function holdWhilePressed({ root, signal, redraw, panel }) {
  const view = root.ownerDocument.defaultView;
  let pressed = false;
  let waiting = false;
  function press(event, holds) {
    if (holds && event.target.closest('.jini-calendar__panel')) pressed = true;
  }
  function release() {
    if (!pressed) return;
    pressed = false;
    // The click follows the release at once, and has to find its button still there.
    setTimeout(() => {
      if (waiting && !pressed && !signal.aborted) redraw();
    });
  }
  // Only the main button clicks. Another one can open a menu and never be seen to come up.
  root.addEventListener('pointerdown', (event) => press(event, event.button === 0), { signal });
  root.addEventListener('keydown', (event) => press(event, event.key === ' '), { signal });
  // The window hears a release wherever it happens. One that is left may never hear it.
  for (const type of ['pointerup', 'pointercancel', 'blur']) view.addEventListener(type, release, { signal });
  view.addEventListener('keyup', (event) => {
    if (event.key === ' ') release();
  }, { signal });
  let drawn = [];
  // True while a drawing has to wait. One that goes ahead leaves none waiting.
  return () => {
    const next = panel();
    waiting = pressed && next.every((part, index) => part === drawn[index]);
    if (!waiting) drawn = next;
    return waiting;
  };
}

// Engines without ResizeObserver keep the sizes measured at each render.
function watchSize({ root, signal, resized }) {
  const Observer = root.ownerDocument.defaultView.ResizeObserver;
  if (!Observer) return;
  const observer = new Observer(() => resized());
  observer.observe(root);
  signal.addEventListener('abort', () => observer.disconnect());
}

// Tick as each minute starts, and at once when a hidden page, whose timers are slowed, returns.
function keepTime({ document, signal, tick }) {
  let timer;
  function schedule() {
    timer = setTimeout(() => {
      tick();
      schedule();
    }, 60_000 - (Date.now() % 60_000));
  }
  schedule();
  document.addEventListener('visibilitychange', tick, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer));
}

const pageSize = 200;
const shortestSplit = 3_600_000;

// The list tool returns at most one page, so a fuller range is read again in halves. The budget keeps
// a range that cannot be split far enough from asking without end.
async function listEvents(invoke, range, budget = { calls: 32 }) {
  budget.calls -= 1;
  const result = await listPage(invoke, range);
  if (result.error || result.events.length < pageSize) return result;
  const start = Date.parse(range.start);
  const end = Date.parse(range.end);
  if (end - start <= shortestSplit || budget.calls < 2) return { ...result, truncated: true };
  const middle = new Date(start + Math.floor((end - start) / 2)).toISOString();
  // Reserve one request for the later half while the earlier half recursively splits.
  budget.calls -= 1;
  const early = await listEvents(invoke, { ...range, end: middle }, budget);
  budget.calls += 1;
  const late = await listEvents(invoke, { ...range, start: middle }, budget);
  return joinHalves(early, late);
}

// An event that crosses the middle is in both halves. Keeping the first keeps the start order.
function joinHalves(early, late) {
  const error = early.error ?? late.error;
  if (error) return { error };
  const key = ({ id, originalStart, sourceId }) => JSON.stringify([id, originalStart, sourceId]);
  const seen = new Set(early.events.map(key));
  return {
    events: [...early.events, ...late.events.filter((event) => !seen.has(key(event)))],
    truncated: early.truncated || late.truncated,
    unavailableSources: [...new Set([...(early.unavailableSources ?? []), ...(late.unavailableSources ?? [])])],
  };
}

async function listPage(invoke, range) {
  try {
    const result = await invoke('calendar_list_events', { range, limit: pageSize });
    if (result?.error || !Array.isArray(result?.events)) {
      return { error: result?.error || 'CALENDAR_UNAVAILABLE' };
    }
    return result;
  } catch {
    return { error: 'CALENDAR_UNAVAILABLE' };
  }
}

async function listHostEvents({ host: { hostEvents, hostEventsTimeoutMs = 10_000 }, range, text }) {
  // The grid waits for the host, so an unanswered request must not keep it loading forever.
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(reject, hostEventsTimeoutMs, Object.assign(
      new Error(text.hostTimeout(hostEventsTimeoutMs / 1000)), { code: 'HOST_EVENTS_TIMEOUT' },
    ));
  });
  try {
    return { events: (await Promise.race([hostEvents?.(range), late])) ?? [] };
  } catch (failure) {
    return { events: [], failure };
  } finally {
    clearTimeout(timer);
  }
}

function reasonOf(failure) {
  const { message = String(failure), code } = failure ?? {};
  return `${message}${code ? ` (${code})` : ''}`;
}

function applyListedEvents(state, result, hosted) {
  const rows = result.events ?? [];
  const sources = new Map((state.sources ?? []).map(source => [source.id, source]));
  const external = rows.filter(event => event.readOnly).map(event => {
    // Prefix the selection key so two providers can publish the same event ID.
    const id = sourceEventKey(event.sourceId, event.id);
    if (!sources.has(event.sourceId)) sources.set(event.sourceId, { id: event.sourceId, name: event.sourceLabel });
    return { ...event, id, note: event.label, details: event.notes, source: event.sourceId, movable: false };
  });
  if (sources.size) state.sources = [...sources.values()];
  state.events = rows.filter(event => !event.readOnly);
  state.hostEvents = [...hosted.events, ...external];
  state.truncated = result.truncated ?? false;
}

function reportListFailures({ result, hosted, text, say, notify }) {
  // Each source is independent, so the grid remains available on a partial read.
  if (hosted.failure) say(text.hostFailure(reasonOf(hosted.failure)));
  if (result.unavailableSources?.length) say(text.hostFailure(result.unavailableSources.join(', ')));
  if (result.error) notify(result.error);
  return !hosted.failure && !result.error;
}

function requests({ root, listeners, state, invoke, host, render, draw, notify, text }) {
  let revision = 0;
  let saving = false;
  const removed = () => listeners.signal.aborted;

  // Controller navigation waits for the final drawing. Internal saves can read back while a button is held.
  // Resolves to true once everything asked for is on the page.
  async function refresh(waitForDraw = false) {
    if (listeners.signal.aborted || saving) return;
    const request = ++revision;
    const { days, range } = visibleRange(state);
    // A form outlives a reload; a question about an event that may have changed does not.
    if (!isForm(state.mode)) state.mode = state.master = state.scope = undefined;
    Object.assign(state, { days, range, events: [], hostEvents: [], truncated: false, pending: true });
    render();
    return load(request, range, waitForDraw);
  }

  async function load(request, range, waitForDraw = false) {
    const [result, hosted] = await Promise.all([listEvents(invoke, range), listHostEvents({ host, range, text })]);
    // Navigation can overtake an earlier response, even if the bridge cannot cancel it.
    if (request !== revision) return;
    state.pending = false;
    applyListedEvents(state, result, hosted);
    if (waitForDraw) {
      if (!await draw(() => request === revision) || request !== revision) return;
    } else {
      render();
    }
    // The calendar's own events still show, and the host's reason stays readable.
    return reportListFailures({ result, hosted, text, say, notify });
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
      state.editing = editTarget(state);
      render();
    } catch {
      if (request === revision) notify();
    } finally {
      saving = root.inert = false;
    }
  }

  // Resolves to the refusal code, if any.
  async function write(name, input) {
    try {
      const result = await invoke(name, input);
      if (result.error) return result.error;
      state.selected = result.event?.id;
      state.originalStart = state.mode = state.master = state.scope = undefined;
    } catch {
      return 'CALENDAR_UNAVAILABLE';
    }
  }

  // Holds the page still for one change. Resolves to nothing if the page is no longer to be drawn,
  // unless the caller has more to send after it.
  async function hold(change, { inert = true, evenIfRemoved = false } = {}) {
    if (saving) return;
    saving = true;
    revision++;
    if (!removed()) root.inert = inert;
    const outcome = await change();
    saving = false;
    if (removed()) return evenIfRemoved ? outcome : undefined;
    root.inert = false;
    return outcome;
  }

  // `drawn` runs once the outcome is on the page, before anything is said about it.
  async function save(name, input, drawn) {
    const outcome = await hold(async () => ({ code: await write(name, input) }));
    if (!outcome) return;
    const { code } = outcome;
    // A save cuts off a load still in flight, so a refused one loads again before saying why.
    const loaded = (!code || state.pending) && await refresh();
    drawn?.();
    if (code) return notify(code);
    // A failed reload keeps its own message.
    if (loaded) confirm(name);
    return loaded;
  }

  // Reads the saved event back. A removed calendar draws nothing, but the presses still waiting on
  // it are saved, and the next one starts from what this one saved.
  async function readBack() {
    if (!removed()) {
      const loaded = await load(++revision, state.range);
      if (!removed()) return loaded;
    }
    const { events, error } = await listEvents(invoke, state.range);
    if (!error) state.events = events.filter(event => !event.readOnly);
    return !error;
  }

  // One step of a run of presses. The open event stays on the page to take the next press, so the
  // page is held without being made inert or emptied until the saved state has been read back.
  async function saveStep(name, input) {
    const outcome = await hold(async () => {
      const code = await write(name, input);
      // A save closes the event; it opens again at once so that the button can be pressed again, and
      // a press held on the panel over the read-back still holds that drawing.
      if (!code) state.mode = 'details';
      return { code, done: !code && await readBack() };
    }, { inert: false, evenIfRemoved: true });
    if (!outcome || removed()) return outcome;
    if (outcome.code) notify(outcome.code);
    else if (outcome.done) confirm(name);
    return outcome;
  }

  function confirm(name) {
    say(name === 'calendar_delete_event' ? text.deleted : text.saved);
  }

  function say(message) {
    root.querySelector('[role="status"]').textContent = message;
  }

  // The item stays where it is until the host has moved it.
  async function moveHost(id, change) {
    const outcome = await hold(async () => {
      try {
        await host.moveHostEvent(id, change);
        return {};
      } catch (failure) {
        return { failure };
      }
    });
    if (!outcome) return;
    const loaded = await refresh();
    if (outcome.failure) return say(text.moveFailure(reasonOf(outcome.failure)));
    return loaded;
  }

  return {
    saving: () => saving, removed, save, saveStep, moveHost, editSeries, refresh,
    destroy() {
      revision++;
      listeners.abort();
      root.inert = false;
    },
  };
}
