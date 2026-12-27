import { button, element, icon, nameForm } from './file-controls.mjs';
import { changedAt, fileRef, fileRow } from './file-row.mjs';

const recentLimit = 20;
const searchDelay = 150;

function failureOf(error, t) {
  // Only typed errors carry text that is safe to show. Raw exceptions get the generic copy.
  if (typeof error?.code === 'string' && typeof error.message === 'string') {
    return { code: error.code, message: t(error.message) };
  }
  return { code: 'OFFICE_FILE_LIST_FAILED', message: t('The Office file command failed.') };
}

function checked(result) {
  if (result?.error) throw Object.assign(new Error(result.error.message), { code: result.error.code });
  return result;
}

function toolbar(view, choose) {
  const { root, t } = view;
  const bar = element(root, 'div', 'jini-office-toolbar');
  const filters = element(root, 'div', 'jini-office-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', t('Show files'));
  view.filters = Object.fromEntries([['all', 'All'], ['recent', 'Recent'], ['trash', 'Trash']].map(([mode, label]) => {
    const node = button(root, 'jini-office-filter', t(label), () => choose(mode));
    node.dataset.filter = mode;
    node.setAttribute('aria-pressed', String(mode === view.mode));
    filters.append(node);
    return [mode, node];
  }));
  const search = element(root, 'label', 'jini-office-search');
  const input = element(root, 'input', 'jini-office-input');
  input.type = 'search';
  input.maxLength = 240;
  input.value = view.search;
  input.placeholder = t('Search by name');
  input.setAttribute('aria-label', t('Search by name'));
  search.append(icon(root, 'search'), input);
  bar.append(filters, search);
  return { bar, input };
}

function newButton(view, action) {
  const label = view.t('New');
  const node = button(view.root, 'jini-office-button is-primary jini-office-new', undefined, action);
  node.title = label;
  node.setAttribute('aria-label', label);
  node.append(icon(view.root, 'add'), element(view.root, 'span', '', label));
  return node;
}

function emptyState(view) {
  const { root, t, search, mode, actions } = view;
  const box = element(root, 'div', 'jini-office-empty');
  box.setAttribute('role', 'status');
  let copy = ['No files found', actions.create ? 'Create a file to get started.' : ''];
  if (mode === 'trash') copy = ['Trash is empty', 'Files you move to Trash appear here.'];
  if (search) copy = ['Nothing matches your search', 'Try a different name.'];
  box.append(element(root, 'p', 'jini-office-empty-title', t(copy[0])));
  if (copy[1]) box.append(element(root, 'p', 'jini-office-empty-hint', t(copy[1])));
  return box;
}

function visibleRows(view) {
  // Hosts with their own list function may return both kinds of row. Keep the ones for this filter.
  const rows = view.rows.filter(row => row.trashed === undefined || row.trashed === (view.mode === 'trash'));
  if (view.mode !== 'recent') return rows;
  return rows.sort((left, right) => (changedAt(right) ?? 0) - (changedAt(left) ?? 0)).slice(0, recentLimit);
}

function renderRows(view) {
  const { root, t, results } = view;
  if (view.failure) { results.replaceChildren(); return; }
  if (!view.rows) {
    const loading = element(root, 'p', 'jini-office-loading', t('Loading files…'));
    loading.setAttribute('role', 'status');
    results.replaceChildren(loading);
    return;
  }
  const rows = visibleRows(view);
  if (!rows.length) { results.replaceChildren(emptyState(view)); return; }
  const list = element(root, 'ul', 'jini-office-files');
  list.append(...rows.map(row => fileRow(view, row)));
  results.replaceChildren(list);
}

function focusRename(view) {
  view.results.querySelector('form input')?.focus();
}

function renderResults(view) {
  const active = view.root.ownerDocument.activeElement;
  const typing = view.results.contains(active) && active.closest('form');
  const { selectionStart, selectionEnd } = active ?? {};
  const mark = typing ? undefined : focusMark(view);
  renderRows(view);
  if (!typing) { restoreFocus(view, mark); return; }
  // A rebuild replaces the rename field, so give it back only to someone who was in it.
  focusRename(view);
  // A new field puts the caret at the end, which would scramble text being typed further up.
  if (Number.isInteger(selectionStart)) view.results.querySelector('form input')?.setSelectionRange(selectionStart, selectionEnd);
}

/** Where keyboard focus sits in the list, so a command can put it back after the rows are rebuilt. */
function focusMark(view) {
  const active = view.root.ownerDocument.activeElement;
  if (!view.results.contains(active)) return undefined;
  const item = active.closest('li');
  if (!item) return undefined;
  return { ref: item.dataset.ref, action: active.closest('form') ? 'rename' : active.dataset.action,
    index: [...item.parentNode.children].indexOf(item) };
}

function focusTarget(view, mark) {
  const items = [...view.results.querySelectorAll('li')];
  const same = items.find(item => item.dataset.ref === mark.ref);
  const item = same ?? items[mark.index];
  if (!item) return view.searchInput;
  const action = same && (item.querySelector('form input') ?? item.querySelector(`[data-action="${mark.action}"]`));
  // On a different row prefer the title, so a repeated Enter does not run the same command on it.
  return action || (item.querySelector('button.jini-office-file-title') ?? item.querySelector('[data-action]') ?? view.searchInput);
}

function restoreFocus(view, mark) {
  if (!mark || view.signal.aborted) return;
  const document = view.root.ownerDocument;
  const active = document.activeElement;
  // Focus that has moved elsewhere, such as into the search box, stays where the user put it.
  if (active && active !== document.body && !view.results.contains(active)) return;
  focusTarget(view, mark).focus();
}

function renderNotice(view) {
  const failure = view.failure ?? view.actionFailure;
  const text = failure?.message ?? view.message;
  view.notice.hidden = !text;
  view.notice.setAttribute('role', failure ? 'alert' : 'status');
  view.notice.textContent = text ?? '';
  if (!failure) { delete view.notice.dataset.code; return; }
  view.notice.dataset.code = failure.code;
  view.notice.append(' ', element(view.root, 'code', 'jini-office-code', failure.code));
}

function render(view) {
  renderNotice(view);
  renderResults(view);
}

function linkedController(view) {
  const controller = new view.root.ownerDocument.defaultView.AbortController();
  view.signal.addEventListener('abort', () => controller.abort(), { once: true });
  return controller;
}

function listQuery(view) {
  return { ...view.query, ...(view.search && { search: view.search }), ...(view.mode === 'trash' && { trash: true }) };
}

async function load(view) {
  view.request?.abort();
  const request = linkedController(view);
  view.request = request;
  view.failure = undefined;
  // Rows already on screen stay until the reply. Loading text is for an empty page only.
  if (!view.rows) render(view);
  try {
    const rows = checked(await view.list(listQuery(view), request.signal));
    if (request.signal.aborted) return;
    view.rows = [...rows];
    // Recent needs a last-changed time. Hide it for catalogs that do not report one.
    if (view.mode === 'all' && !view.search) view.filters.recent.hidden = rows.length > 0 && !rows.some(changedAt);
  } catch (error) {
    if (request.signal.aborted) return;
    view.failure = failureOf(error, view.t);
  }
  render(view);
}

async function run(view, command) {
  if (view.busy || view.signal.aborted) return;
  const mark = focusMark(view);
  view.busy = true;
  view.actionFailure = view.message = undefined;
  render(view);
  try {
    const result = checked(await command(view.signal));
    if (view.signal.aborted) return;
    // A host can answer with its own notice, for example while a deletion waits for review.
    if (typeof result?.message === 'string') view.message = result.message;
  } catch (error) {
    if (view.signal.aborted) return;
    view.actionFailure = failureOf(error, view.t);
  }
  view.busy = false;
  // Reload after failures too, so a stale revision is replaced before the next try.
  await load(view);
  restoreFocus(view, mark);
}

function closeCreate(view) {
  view.createSlot.replaceChildren();
  view.newButton.focus();
}

async function create(view, title) {
  let created;
  await run(view, async signal => {
    created = await view.actions.create(title, signal);
    return created;
  });
  const ref = typeof created === 'string' ? created : fileRef(created);
  if (view.signal.aborted || view.actionFailure || !created) return;
  closeCreate(view);
  // A reply without a file reference still created the file, which the reloaded list now shows.
  if (ref === undefined) return;
  await view.open(view.piece, 'editor', { ref });
}

function showCreate(view) {
  const { root, t } = view;
  view.createSlot.replaceChildren(nameForm({
    root, value: '', label: t('File name'), submitLabel: t('Create'), cancelLabel: t('Cancel'),
    onSubmit: title => { void create(view, title); }, onCancel: () => closeCreate(view),
  }));
  view.createSlot.querySelector('input').focus();
}

function bindView(view) {
  view.run = command => { void run(view, command); };
  view.openFile = row => {
    const ref = fileRef(row);
    if (view.openNamedFile) return void view.openNamedFile({ piece: view.piece, view: 'editor', ref, title: row.title });
    void view.open(view.piece, 'editor', { ref });
  };
  view.startRename = row => {
    view.renaming = fileRef(row);
    view.draft = undefined;
    renderResults(view);
    focusRename(view);
  };
  view.stopRename = row => {
    view.renaming = view.draft = undefined;
    renderResults(view);
    const item = [...view.results.querySelectorAll('li')].find(node => node.dataset.ref === String(fileRef(row)));
    item?.querySelector('[data-action="rename"]')?.focus();
  };
}

function watchSearch(view, input) {
  const host = view.root.ownerDocument.defaultView;
  let timer;
  input.addEventListener('input', () => {
    host.clearTimeout(timer);
    timer = host.setTimeout(() => {
      view.search = input.value.trim();
      void load(view);
    }, searchDelay);
  });
  view.signal.addEventListener('abort', () => host.clearTimeout(timer), { once: true });
}

function chooseMode(view, mode) {
  view.mode = mode;
  view.rows = view.renaming = view.draft = view.actionFailure = view.message = undefined;
  for (const [key, node] of Object.entries(view.filters)) node.setAttribute('aria-pressed', String(key === mode));
  view.createSlot.replaceChildren();
  for (const control of view.createControls) control.hidden = mode === 'trash';
  render(view);
  void load(view);
}

function attachCreateControls(view, context, bar) {
  if (view.actions.create) {
    view.newButton = newButton(view, () => showCreate(view));
    view.createControls.push(view.newButton);
    bar.append(view.newButton);
  }
  const [importButton, importInput] = context.importPicker?.(context, command => run(view, command)) ?? [];
  if (importButton) {
    view.createControls.push(importButton);
    bar.append(importButton, importInput);
  }
  for (const control of view.createControls) control.hidden = view.trash;
}

/**
 * The shared Docs and Spreadsheets list page. `list(query, signal)` reads the catalog.
 * Each entry in `actions` is optional, and a missing one removes its control.
 * `canChange(row)` leaves the row controls off rows the commands cannot accept.
 */
export async function mountFileList(context, options) {
  const { piece, kind, list, actions = {}, query = {}, canChange = () => true } = options;
  const { root, signal, t, open, locale } = context;
  if (signal.aborted) return;
  // The search box and filters own these two, so a routed value only seeds them.
  const { search, query: alias, trash, ...base } = query;
  const view = { root, signal, t, open, locale, piece, kind, list, actions, canChange, query: base,
    mode: trash ? 'trash' : 'all', search: search ?? alias ?? '', busy: false,
    openNamedFile: context.openFile, createControls: [],
    get trash() { return this.mode === 'trash'; } };
  bindView(view);
  const page = element(root, 'div', 'jini-office-file-list');
  const { bar, input } = toolbar(view, mode => chooseMode(view, mode));
  view.searchInput = input;
  attachCreateControls(view, context, bar);
  view.createSlot = element(root, 'div', 'jini-office-create');
  view.notice = element(root, 'p', 'jini-office-notice');
  view.results = element(root, 'div', 'jini-office-results');
  page.append(bar, view.createSlot, view.notice, view.results);
  root.replaceChildren(page);
  watchSearch(view, input);
  render(view);
  await load(view);
}
