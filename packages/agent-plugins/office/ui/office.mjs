import docs from '../docs/page.mjs';
import spreadsheets from '../spreadsheets/page.mjs';
import slides, { loadSlidesPage } from '../slides/page.mjs';
import pdf from '../pdf/page.mjs';
import exportsPage from '../export/page.mjs';
import notes from '../notes/page.mjs';
import stickies from '../stickies/page.mjs';
import { officeTranslator } from './copy.mjs';
import { createFileFrame, fileViews, importPicker } from './file-frame.mjs';

const pages = [docs, spreadsheets, slides, pdf, exportsPage, notes, stickies];

function pageLocale(root, locale) {
  return locale ?? root.closest('[lang]')?.lang ?? 'en';
}

function element(root, tag, className, value = '') {
  const node = root.ownerDocument.createElement(tag);
  node.className = className;
  node.textContent = value;
  return node;
}

function unavailableTool() {
  const error = new Error('The host has not connected the Office tool transport.');
  error.code = 'OFFICE_TOOL_TRANSPORT_UNAVAILABLE';
  throw error;
}

function showStatus(root, { code, message }, t) {
  const status = element(root, 'p', 'jini-office-status', t(message));
  status.setAttribute('role', code ? 'alert' : 'status');
  if (code) status.dataset.code = code;
  root.replaceChildren(status);
}

function navigation(root, available, t, open) {
  const nav = element(root, 'nav', 'jini-office-frame-menu');
  nav.setAttribute('aria-label', t('Folders'));
  const tabs = new Map(available.map(({ piece, title }) => {
    const tab = element(root, 'button', 'jini-office-tab', t(title));
    tab.type = 'button';
    tab.dataset.piece = piece;
    tab.addEventListener('click', () => { void open(piece); });
    nav.append(tab);
    return [piece, tab];
  }));
  return { nav, tabs };
}

async function showPage({ panel, route, load, context, signal }) {
  try {
    const adapter = await load({ route, signal });
    // A host import can finish after navigation or teardown.
    if (signal.aborted) return;
    panel.replaceChildren();
    return { close: await adapter.mount({ ...context, root: panel, route, signal }) };
  } catch (error) {
    if (signal.aborted) return;
    const failure = typeof error?.code === 'string' && typeof error.message === 'string'
      ? error : { code: 'OFFICE_PAGE_MOUNT_FAILED', message: 'Could not mount the selected Office page.' };
    showStatus(panel, failure, context.t);
  }
}

function outlet({ root, tabs, available, loaders, context, slidesContext, saves, selectFile }) {
  let active;
  let destroyed = false;
  function destroy() {
    const closing = active;
    active = undefined;
    closing?.controller.abort();
    if (closing?.dispose) void dispose(closing, closing.dispose);
  }

  /** A page that throws while closing must not block the next one. */
  async function dispose(page, close) {
    try { await close(); }
    catch (error) {
      // A page that handed over its save is reported by that save.
      if (!page.saving) saves.track({ piece: page.piece, saving: Promise.reject(error) });
    }
  }

  async function open(piece, view, params) {
    if (destroyed) return;
    const page = available.find(candidate => candidate.piece === piece);
    const mode = view ?? page?.views[0];
    if (!page?.views.includes(mode)) {
      const error = { code: 'OFFICE_PAGE_NOT_FOUND', message: 'The requested Office page is unavailable.' };
      destroy();
      showStatus(root, error, context.t);
      return error;
    }

    destroy();
    const controller = new root.ownerDocument.defaultView.AbortController();
    const panel = element(root, 'section', 'jini-office-page');
    Object.assign(panel.dataset, { piece, view: mode });
    panel.setAttribute('aria-label', context.t(page.title));
    root.replaceChildren(panel);
    const mounted = { controller, piece, saving: false };
    const onLeaveSave = (saving, file) => {
      mounted.saving = true;
      saves.track({ piece, saving, file });
    };
    const guardClose = guard => {
      mounted.guard = guard;
      return () => { if (mounted.guard === guard) mounted.guard = undefined; };
    };
    active = mounted;
    // Only the Slides adapter receives the host's deck deletion ports.
    const pageContext = piece === 'slides' ? { ...context, ...slidesContext } : context;
    const mountedPage = await openPage({ panel, load: loaders[piece], route: { piece, view: mode, params }, context: { ...pageContext, open: select, openFile: target => select(target.piece, target.view, { ref: target.ref }, target.title), onLeaveSave, guardClose }, saves, signal: controller.signal });
    finishMount(mounted, mountedPage);
  }

  function finishMount(mounted, page) {
    // A late adapter only owns its detached panel and must release its resources.
    if (mounted.controller.signal.aborted) {
      if (page?.close) void dispose(mounted, page.close);
      return;
    }
    mounted.dispose = page?.close;
    mounted.loaded = Boolean(page);
  }

  async function select(piece, view, params, title) {
    saves.clearNotice();
    selectFile({ piece, view, params, title });
    for (const [key, tab] of tabs) {
      const selected = key === piece;
      tab.dataset.selected = String(selected);
      tab.setAttribute('aria-current', selected ? 'page' : 'false');
    }
    return open(piece, view, params);
  }
  // Closing a page drops its guard with it.
  return { open: select, loaded: () => Boolean(active?.loaded), guard: () => active?.guard, destroy() { destroyed = true; destroy(); } };
}

const saveLimitMs = 10_000;
const saveTimeout = 'OFFICE_SAVE_TIMEOUT';

/**
 * Rejects when a save hangs, so its page can open again. The request itself goes on: it carries the
 * revision it was based on, so the server refuses it once a newer edit is saved.
 */
function limitSave(saving) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Saving took too long, so your last changes may be missing.'), { code: saveTimeout })), saveLimitMs);
  });
  return Promise.race([saving, late]).finally(() => clearTimeout(timer));
}

function saveFailure(error) {
  return {
    code: typeof error?.code === 'string' ? error.code : 'OFFICE_SAVE_FAILED',
    message: typeof error?.message === 'string' ? error.message : '',
  };
}

/** Follows the edits a page was still saving when it closed. */
function leaveSaves({ root, t, onSaveFailed }) {
  const pending = new Map();
  let notice;
  function failed({ piece, error, file: { id, title } = {} }) {
    const { code, message } = saveFailure(error);
    if (onSaveFailed) return onSaveFailed({ piece, code, message, id, title });
    // A save that ran out of time may still have worked, so only a real failure says "not saved".
    const reason = code === saveTimeout ? t(message) : `${t('Your last changes were not saved.')} ${t(message)}`;
    notice?.remove();
    notice = element(root, 'p', 'jini-office-status', `${title ? `${title}: ` : ''}${reason}`.trim());
    notice.setAttribute('role', 'alert');
    notice.dataset.code = code;
    root.prepend(notice);
  }
  return {
    pending: piece => pending.get(piece)?.size > 0,
    anyPending: () => [...pending.values()].some(running => running.size > 0),
    settled: piece => Promise.allSettled(pending.get(piece) ?? []),
    clearNotice: () => { notice?.remove(); },
    track({ piece, saving, file }) {
      const saves = pending.get(piece) ?? new Set();
      const reported = limitSave(saving).catch(error => failed({ piece, error, file })).finally(() => saves.delete(reported));
      pending.set(piece, saves.add(reported));
    },
  };
}

/**
 * Keeps the window open while edits are unsaved, and saves them so that a later close goes through.
 * A desktop window shows no dialog for a refused close, so edits whose save failed or hung are let go
 * on the next attempt. A new edit changes the page's version, which holds the window again.
 */
function closeGuard({ view, current, saves }) {
  const attempts = new WeakMap();

  function attemptSave(guard) {
    const attempt = { version: guard.version(), running: true, failed: false };
    const settle = () => {
      attempt.running = false;
      // A page reports its own save errors, so what is still unsaved decides.
      attempt.failed = guard.unsaved() && Object.is(guard.version(), attempt.version);
    };
    limitSave(new Promise(resolve => resolve(guard.save()))).then(settle, settle);
    return attempt;
  }

  function holds(guard) {
    if (!guard?.unsaved()) return false;
    const attempt = attempts.get(guard);
    if (attempt?.running) return true;
    if (attempt?.failed && Object.is(attempt.version, guard.version())) return false;
    attempts.set(guard, attemptSave(guard));
    return true;
  }

  function beforeUnload(event) {
    // Ask the open page first, so its save starts even when an earlier one already holds the window.
    const held = holds(current());
    if (!held && !saves.anyPending()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  view.addEventListener('beforeunload', beforeUnload);
  return () => view.removeEventListener('beforeunload', beforeUnload);
}

async function openPage({ panel, load, route, context, saves, signal }) {
  if (!load) {
    showStatus(panel, {
      code: 'OFFICE_PAGE_ADAPTER_UNAVAILABLE',
      message: 'The host has not connected an adapter for this Office page.',
    }, context.t);
    return;
  }
  if (saves.pending(route.piece)) {
    showStatus(panel, { message: 'Saving your last changes…' }, context.t);
    await saves.settled(route.piece);
    if (signal.aborted) return;
  }
  showStatus(panel, { message: 'Opening Office…' }, context.t);
  return showPage({ panel, route, load, context, signal });
}

export function mountOffice({ root, invoke = unavailableTool }, {
  locale, translate, loaders = {}, disabledPieces = [], initial = {}, deleteDeck, onRequestDelete, onSaveFailed, importFiles = {},
} = {}) {
  const resolvedLocale = pageLocale(root, locale);
  const t = officeTranslator({ locale: resolvedLocale, translate });
  const available = pages.filter(({ piece }) => !disabledPieces.includes(piece));
  const content = element(root, 'div', 'jini-office-content');
  const { nav: folders, tabs } = navigation(root, available, t, (piece) => host.open(piece));
  const lifetime = new root.ownerDocument.defaultView.AbortController();
  const frame = createFileFrame({ root, t, available, folders, importFiles, signal: lifetime.signal,
    open: ({ piece, view, params, title }) => host.open(piece, view, params, title) });
  const defaults = invoke === unavailableTool ? {} : { slides: loadSlidesPage };
  const saves = leaveSaves({ root, t, onSaveFailed });
  const host = outlet({ root: content, tabs, available, loaders: { ...defaults, ...loaders }, context: { locale: resolvedLocale, t, invoke, importFiles, importPicker }, slidesContext: { deleteDeck, onRequestDelete }, saves, selectFile: frame.select });
  const unguard = closeGuard({ view: root.ownerDocument.defaultView, current: host.guard, saves });
  root.setAttribute('aria-label', t('Office'));
  root.replaceChildren(...frame.elements, content);
  return {
    ready: host.open(initial.piece ?? available[0]?.piece, initial.view, initial.params),
    open: host.open,
    openFiles: frame.state,
    async view({ piece, ref, title }) {
      if (lifetime.signal.aborted || !Object.hasOwn(fileViews, piece) || !available.some(page => page.piece === piece)) return false;
      await host.open(piece, fileViews[piece], { ref }, title);
      return host.loaded() && frame.state().some(file => file.active && file.piece === piece && file.ref === ref);
    },
    destroy() {
      lifetime.abort();
      unguard();
      host.destroy();
      root.replaceChildren();
    },
  };
}
