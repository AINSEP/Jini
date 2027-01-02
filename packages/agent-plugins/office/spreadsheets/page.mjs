import { spreadsheetFragment } from './fragment.mjs';
import { mountSpreadsheetList } from './list.mjs';
import { spreadsheetCopy } from "./copy.mjs";
import { attachGrid } from './grid.mjs';
import { renderPreview } from './preview.mjs';
import { exportWarnings } from '../ui/export-warnings.mjs';

function systemAppearance(root) {
  const document = root.ownerDocument;
  const view = document.defaultView;
  const scheme = document.documentElement.dataset.colorScheme || document.documentElement.dataset.theme;
  return {
    locale: document.documentElement.lang || 'en',
    dark: scheme ? scheme === 'dark' : view.matchMedia('(prefers-color-scheme: dark)').matches,
  };
}

function localeOverride(locale) {
  return locale ? { locale } : {};
}

function actions({ root, state, bindings, target, change, save, loadLatest, report, signal, t }) {
  const update = patch => change(() => bindings.patch({ ...target, revision: state.snapshot.revision, patch }, signal));
  let latest;
  const format = async type => {
    const own = type === 'xlsx' ? state.grid?.exportWarnings?.() : undefined;
    const current = latest = {};
    showExportNotice(root, exportWarnings(own), t);
    const file = await bindings.download({ ...target, revision: state.snapshot.revision, format: type,
      ...(type === 'csv' && { sheet: state.grid?.activeSheet() ?? state.selection.current?.sheet }) }, signal);
    // The notice speaks of the last export asked for, so a slower earlier one does not replace it.
    if (current === latest && !signal.aborted) showExportNotice(root, exportWarnings(own, file), t);
    return file;
  };
  const handlers = {
    accept: () => update({ op: 'accept' }),
    undo: () => update({ op: 'undo' }),
    ask: () => bindings.ask?.(state.selection.current),
    retry: save,
    latest: loadLatest,
    dismiss: () => showUnsaved(root),
    pick: () => change(() => bindings.pick(signal)),
    xlsx: () => format('xlsx'),
    csv: () => format('csv'),
  };
  root.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button || button.disabled) return;
    Promise.resolve().then(() => handlers[button.dataset.action]?.()).catch(report);
  }, { signal });
  return { handlers, update };
}

/** Says, at the moment of export, what the XLSX file cannot keep. */
// For CSV, and for what only the host's exporter knows, it speaks when the download returns.
function showExportNotice(root, warnings, t) {
  const notice = root.querySelector('[data-export-notice]');
  if (!notice) return;
  notice.hidden = !warnings.length;
  notice.textContent = warnings.map(warning => t(warning)).join(' ');
}

/** The menu row's actions: only what can run now, and host actions only when the host supplies them. */
function menuActions({ root, state, bindings, target, options, controls, save, change, signal, report }) {
  const enabled = enabledActions(state, bindings);
  const { snapshot, grid } = state;
  const own = options.fileActions ?? {};
  const file = (name, work) => work && snapshot ? { [name]: () => work(target, state.snapshot, signal) } : {};
  return {
    status: root.querySelector('[role="status"]').textContent,
    onError: report,
    ...(grid && !snapshot.pending && { run: (command, input) => grid.run(command, input) }),
    ...(enabled.undo && { undoSaved: controls.handlers.undo }),
    ...(enabled.xlsx && { exportXlsx: controls.handlers.xlsx, exportCsv: controls.handlers.csv }),
    ...(grid && !snapshot.pending && { addChart: async chart => {
      const range = state.selection.current?.range;
      if (state.dirty) await save();
      await change(() => bindings.patch({ ...target, revision: state.snapshot.revision,
        patch: { op: 'sheet.add_chart', sheet: grid.activeSheet(), range, ...chart } }, signal), true);
    } }),
    ...file('rename', own.rename), ...file('duplicate', own.duplicate), ...file('trash', own.trash), ...file('importFile', own.import),
    ...(options.details && { details: () => options.details(target, state.snapshot) }),
  };
}

/** Draws the menu row from the host's view module. Without one the header buttons stay as they are. */
function menuRow({ root, options, bindings, locale, signal, chrome, report }) {
  let row;
  let pending;
  if (options.loadChrome) {
    pending = Promise.resolve(options.loadChrome()).then(({ mountSheetMenuRow }) => {
      if (signal.aborted) return;
      row = mountSheetMenuRow(root.querySelector('[data-menu]'), { chrome: chrome(), locale });
      root.dataset.menuRow = 'true';
      for (const name of ['ask', 'pick']) root.querySelector(`[data-action="${name}"]`).hidden = !bindings[name];
      const exports = root.querySelector('.jini-office-spreadsheets__menu');
      if (exports) exports.hidden = true;
    }).catch(report);
  }
  return { ready: pending, update: () => row?.update(chrome()), destroy: () => row?.destroy() };
}

const staleCodes = new Set(['stale-revision', 'revision-conflict']);

function cellAddress({ sheet, row, column }) {
  let name = '';
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return `${sheet}!${name}${row + 1}`;
}

/** Lists the cell values that did not reach the workbook. Without `cells`, clears the list. */
function showUnsaved(root, cells, t) {
  const panel = root.querySelector('[data-unsaved]');
  if (!panel) return;
  panel.hidden = !cells;
  const list = panel.querySelector('ul');
  if (!cells) return list.replaceChildren();
  panel.querySelector('p').textContent = t('Your changes were not saved. Apply these cell values again if you still want them. Formatting and layout changes are not listed.');
  for (const cell of cells) {
    const item = root.ownerDocument.createElement('li');
    item.textContent = `${cellAddress(cell)}: ${cell.formula ?? cell.value ?? t('(cleared)')}`;
    list.append(item);
  }
}

/** A workbook with too many styles opens without them. Says so for as long as it stays open. */
function showLayoutNotice(root, { workbook }, t) {
  const notice = root.querySelector('[data-layout-notice]');
  if (!notice) return;
  // The flag is searched for as JSON text so that a large grid is not parsed again. Inside a cell's value the quotes would be escaped.
  notice.hidden = !workbook.grid?.includes('"xlsxStylesOmitted":true');
  notice.textContent = notice.hidden ? '' : t('This workbook has too many cell styles to show them here. An exported file keeps its original layout: changes to styles, merged cells and sizes made here are not exported, and formatting does not move with inserted or deleted rows and columns.');
}

/** Only a stale save can be answered by loading the newer workbook, and only if the grid can list what it holds. */
function offersLatest({ conflict, dirty, grid }) {
  return Boolean(conflict && dirty && grid?.edits);
}

function renderChrome(root, state, t, bindings) {
  const { snapshot, dirty, failed } = state;
  const { title, pending, canUndo } = snapshot ?? {};
  root.dataset.suggested = String(Boolean(pending));
  root.querySelector('[data-title]').textContent = title ?? t('Spreadsheets');
  root.querySelector('[data-review]').hidden = !(pending || canUndo);
  root.querySelector('[data-pending]').textContent = pending ? t('Suggestions awaiting review') : '';
  root.querySelector('[data-grid]').inert = Boolean(pending);
  const latest = root.querySelector('[data-action="latest"]');
  if (latest) latest.hidden = !offersLatest(state);
  root.querySelector('[data-action="retry"]').hidden = !(failed && dirty) || offersLatest(state);
  const enabled = enabledActions(state, bindings);
  for (const button of root.querySelectorAll('[data-action]')) button.disabled = !enabled[button.dataset.action];
  state.drawMenu?.();
}

function enabledActions(state, bindings) {
  const { snapshot, dirty, loading } = state;
  const editable = Boolean(snapshot) && !dirty && !loading;
  const { pending, canUndo } = snapshot ?? {};
  const exportable = editable && bindings.download;
  return {
    ask: bindings.ask,
    pick: bindings.pick,
    accept: editable && pending,
    undo: editable && canUndo,
    retry: dirty && !loading,
    latest: offersLatest(state) && !loading,
    dismiss: true,
    xlsx: exportable,
    csv: exportable,
  };
}

function gridState() {
  return { snapshot: undefined, grid: undefined, selection: { current: undefined, publish: undefined },
    loading: false, dirty: false, failed: false, conflict: false, edits: 0, committing: false, running: undefined, sending: undefined, timer: undefined };
}

function gridRendering({ root, state, bindings, loadGrid, appearance, readOnly, t, mountChart, full, report, changed }) {
  const gridElement = root.querySelector('[data-grid]');
  const status = root.querySelector('[role="status"]');
  let removeGrid;
  let removeCharts;

  function render(snapshot, keepGrid = false) {
    state.snapshot = snapshot;
    removeCharts?.();
    renderChrome(root, state, t, bindings);
    showLayoutNotice(root, snapshot, t);
    const showGrid = Boolean(loadGrid && !readOnly);
    gridElement.hidden = !showGrid;
    removeCharts = renderPreview({ preview: root.querySelector('[data-preview]'), charts: root.querySelector('[data-charts]'),
      snapshot, t, mountChart, showPreview: !showGrid });
    if (!showGrid || keepGrid) return;
    removeGrid?.();
    state.grid = undefined;
    status.textContent = t('Opening spreadsheet…');
    removeGrid = attachGrid({ parent: gridElement, snapshot, appearance, loadGrid, selection: state.selection, changed, full,
      opened: grid => {
        state.grid = grid;
        const selected = grid.selection();
        state.selection.publish(selected);
        status.textContent = '';
        state.drawMenu?.();
      }, report });
  }

  function close() {
    removeGrid?.();
    removeCharts?.();
    removeGrid = removeCharts = undefined;
  }
  return { render, close };
}

function gridAutosave({ root, state, bindings, target, t, signal, change }) {
  const view = root.ownerDocument.defaultView;
  // Closing the page must not cancel a save, so saves get a signal that never aborts.
  const saveSignal = new view.AbortController().signal;
  let editVersion = 0;

  function schedule() {
    view.clearTimeout(state.timer);
    state.timer = view.setTimeout(save, 400);
  }

  function changed() {
    if (signal.aborted) return;
    editVersion++;
    // Committing the open cell for a closing window is not a new edit of the user's.
    if (!state.committing) state.edits++;
    state.dirty = true;
    state.failed = false;
    renderChrome(root, state, t, bindings);
    schedule();
  }

  async function send(snapshot, grid, onCaptured) {
    const change = grid.captureChange?.(snapshot.gridPatches === true);
    const patch = change?.patch ?? { op: 'sheet.capture', grid: grid.capture() };
    onCaptured?.();
    const publish = next => bindings.patch({ ...target, revision: snapshot.revision, patch: next }, saveSignal);
    const saved = await publish(patch).catch(error => {
      // Only a refused patch is worth resending: offline, permission and server faults would refuse the whole grid too.
      if (!change?.whole || error?.code !== 'invalid-data') throw error;
      // The same incremental patch would be refused again with every later edit, so send the whole grid.
      return publish(change.whole());
    });
    if (saved) change?.accept();
    return saved;
  }

  function save() {
    if (state.running) return schedule();
    state.running = saveNow().finally(() => { state.running = undefined; });
    return state.running;
  }

  async function saveNow() {
    const { grid, snapshot } = state;
    if (!grid || !state.dirty || signal.aborted) return;
    if (state.loading || grid.editing()) return schedule();
    const version = editVersion;
    const result = await change(() => {
      state.sending = { version, done: send(snapshot, grid) };
      return state.sending.done;
    }, true);
    state.sending = undefined;
    // A later edit may land while the prior capture is being published.
    if (result && editVersion === version) {
      state.dirty = state.failed = state.conflict = false;
      root.querySelector('[role="status"]').textContent = '';
      renderChrome(root, state, t, bindings);
    }
  }
  return { changed, save, send, version: () => editVersion };
}

function gridLeave({ state, target, view, save, send, close, commitCell, version, guardClose, report, onLeaveSave }) {
  /** Saves before the window closes, without the pause that follows typing. */
  async function saveOnClose() {
    view.clearTimeout(state.timer);
    const { running } = state;
    if (running) {
      await running;
      if (state.failed) return;
    }
    await commitCell();
    await save();
  }

  // Opening a cell already marks the workbook dirty, and typing there reports nothing more.
  const unsaved = () => state.dirty || Boolean(state.grid?.editing());

  /** Commits an open cell edit, then saves the workbook after any save that is still running. */
  async function saveLatest({ grid, sending, snapshot }) {
    try {
      if (grid.editing()) await grid.finishEditing?.({});
      const latest = sending ? await sending.done : snapshot;
      return await send(latest, grid, close);
    } catch (error) {
      close();
      throw error;
    }
  }

  const unguard = guardClose?.({ unsaved, version: () => state.edits, save: () => saveOnClose().catch(report) });
  return () => {
    unguard?.();
    view.clearTimeout(state.timer);
    const { grid, sending, snapshot } = state;
    if (!grid || !unsaved()) return close();
    const saved = sending?.version === version() && !grid.editing();
    const saving = saved ? sending.done : saveLatest(state);
    if (saved) close();
    saving.catch(() => {});
    onLeaveSave?.(saving, { id: target.ref, title: snapshot.title });
  };
}

function sheetEditor({ root, state, bindings, target, loadGrid, appearance, readOnly, t, mountChart, full, report, signal, onLeaveSave, guardClose }) {
  const view = root.ownerDocument.defaultView;
  const { render, close } = gridRendering({
    root, state, bindings, loadGrid, appearance, readOnly, t, mountChart, full, report, changed: () => saver.changed(),
  });
  const saver = gridAutosave({ root, state, bindings, target, t, signal, change });
  const destroy = gridLeave({ state, target, view, ...saver, close, commitCell, guardClose, report, onLeaveSave });

  async function change(work, keepGrid = false) {
    if (state.loading || signal.aborted) return;
    state.loading = true;
    try {
      const snapshot = await work();
      if (snapshot && !signal.aborted) render(snapshot, keepGrid);
      return snapshot;
    } catch (error) {
      report(error);
    } finally {
      state.loading = false;
      if (!signal.aborted) renderChrome(root, state, t, bindings);
    }
  }

  async function commitCell() {
    const { grid } = state;
    if (!grid?.editing()) return;
    state.committing = true;
    try { await grid.finishEditing?.({}); }
    finally { state.committing = false; }
  }

  /** Replaces a stale grid with the newer workbook, after listing the values the grid still holds. */
  function loadLatest() {
    return change(async () => {
      const latest = await bindings.open(target, signal);
      if (signal.aborted) return undefined;
      await commitCell();
      // Listed against the last saved workbook, not the one the grid first opened.
      showUnsaved(root, await state.grid.edits({ since: state.snapshot.workbook.worksheets }), t);
      view.clearTimeout(state.timer);
      state.dirty = state.failed = state.conflict = false;
      return latest;
    });
  }

  state.selection.publish = next => {
    state.selection.current = next;
    bindings.select?.({ ...target, title: state.snapshot.title, ...next });
  };
  return { render, change, save: saver.save, loadLatest, destroy };
}

function editorTransport(invoke) {
  const call = (name, input, signal) => {
    if (!invoke) throw Object.assign(new Error('The host has no spreadsheet editor transport.'), { code: 'missing-capability' });
    return invoke(name, input, { signal });
  };
  return {
    open: (input, signal) => call('editorOpen', input, signal),
    patch: (input, signal) => call('editorPatch', input, signal),
  };
}

/** Loads the workbook. Returns nothing when rendering it would only disturb the open grid. */
async function loadSnapshot({ state, open, followed }) {
  const snapshot = await open();
  // An edit that began while the request ran must stay on screen. Its save then reports a stale revision.
  if (state.dirty) return undefined;
  if (followed && !state.failed && snapshot?.revision === state.snapshot?.revision) return undefined;
  state.failed = false;
  return snapshot;
}

/** Reopens the workbook after a change made outside this page. */
function followChanges({ state, target, subscribe, refresh, view }) {
  let timer;
  const changed = () => {
    view.clearTimeout(timer);
    // Let a running request or an unfinished save settle first. After a failed save, `refresh` keeps the edits on screen.
    if (state.loading || (state.dirty && !state.failed)) timer = view.setTimeout(changed, 400);
    else refresh();
  };
  const unsubscribe = subscribe?.(target, changed);
  return () => {
    view.clearTimeout(timer);
    unsubscribe?.();
  };
}

function translateControls(root, t) {
  for (const element of root.querySelectorAll('[data-action], summary')) element.textContent = t(element.textContent.trim());
  root.setAttribute('aria-label', t('Spreadsheets'));
  root.querySelector('[data-grid]').setAttribute('aria-label', t('Spreadsheet grid'));
}

function pageLocale(root, options) {
  return options.locale ?? root.ownerDocument.documentElement.lang ?? 'en';
}

function gridAppearance(root, options) {
  return options.appearance ?? (() => ({ ...systemAppearance(root), ...localeOverride(options.locale) }));
}

/** The host supplies its existing authenticated transport and can inject its own engine and UI hooks. */
export function mountOfficeSpreadsheets({ root, invoke, page }, options = {}) {
  const target = options.target ?? page?.target ?? {};
  const t = options.t ?? (message => spreadsheetCopy(options.locale ?? root.ownerDocument.documentElement.lang, message));
  translateControls(root, t);
  options.decorateControls?.(root);
  const bindings = options.bindings ?? editorTransport(invoke);
  const state = gridState();
  const listeners = new root.ownerDocument.defaultView.AbortController();
  const signal = listeners.signal;
  const report = error => {
    if (signal.aborted) return;
    const status = root.querySelector('[role="status"]');
    status.dataset.code = error?.code ?? 'io-failed';
    status.textContent = t(error?.message ?? 'Could not open the spreadsheet.');
    state.failed = true;
    state.conflict ||= staleCodes.has(error?.code);
    renderChrome(root, state, t, bindings);
  };
  const load = followed => {
    // Keep any unsaved native changes on screen until their capture completes or the user retries.
    if (state.dirty) return undefined;
    return editor.change(() => loadSnapshot({ state, open: () => bindings.open(target, signal), followed }));
  };
  const refresh = () => load(false);
  const editor = sheetEditor({ root, state, bindings, target, loadGrid: options.loadGrid,
    appearance: gridAppearance(root, options), readOnly: options.readOnly, full: root.dataset.office === 'true',
    t, mountChart: options.mountChart, report, signal, onLeaveSave: options.onLeaveSave, guardClose: options.guardClose });
  const controls = actions({ root, state, bindings, target, change: editor.change, save: editor.save, loadLatest: editor.loadLatest, report, signal, t });
  const menu = menuRow({ root, options, bindings, signal, report,
    locale: pageLocale(root, options),
    chrome: () => menuActions({ root, state, bindings, target, options, controls, save: editor.save, change: editor.change, signal, report }) });
  state.drawMenu = menu.update;
  renderChrome(root, state, t, bindings);
  const ready = Promise.all([refresh(), menu.ready]);
  const unfollow = followChanges({ state, target, subscribe: options.subscribe, refresh: () => load(true), view: root.ownerDocument.defaultView });
  return { ready, refresh, destroy() {
    if (signal.aborted) return;
    listeners.abort();
    unfollow();
    state.drawMenu = undefined;
    menu.destroy();
    editor.destroy();
  } };
}

function loadSheetChrome() {
  return import('../slides/sheet-chrome.bundle.mjs');
}

export function createSpreadsheetPageAdapter(options = {}) {
  const list = options.list ?? (({ invoke, query, signal }) => invoke('sheet_list', query, { signal }));
  return {
    async mount(context) {
      const { root, route, signal, invoke, locale, t, onLeaveSave, guardClose } = context;
      if (route.view === 'list') return mountSpreadsheetList(context, list, options.actions);
      root.innerHTML = spreadsheetFragment;
      // The editable grid gets command chrome by default. Read-only previews keep their lightweight header.
      const editor = mountOfficeSpreadsheets({ root: root.firstElementChild, invoke }, {
        ...options, loadChrome: options.loadChrome ?? (options.loadGrid && !options.readOnly ? loadSheetChrome : undefined), onLeaveSave, guardClose, locale, t: message => {
          const translated = t(message);
          return translated === message ? spreadsheetCopy(locale, message) : translated;
        }, target: route.params,
      });
      signal.addEventListener('abort', editor.destroy, { once: true });
      await editor.ready;
      return () => {
        signal.removeEventListener('abort', editor.destroy);
        editor.destroy();
      };
    },
  };
}

export default Object.freeze({
  piece: 'spreadsheets',
  title: 'Spreadsheets',
  views: Object.freeze(["list", "editor"]),
});
