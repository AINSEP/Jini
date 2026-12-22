import docs from '../docs/page.mjs';
import spreadsheets from '../spreadsheets/page.mjs';
import slides, { loadSlidesPage } from '../slides/page.mjs';
import pdf from '../pdf/page.mjs';
import exportsPage from '../export/page.mjs';
import notes from '../notes/page.mjs';
import stickies from '../stickies/page.mjs';
import { officeTranslator } from './copy.mjs';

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
  const nav = element(root, 'nav', 'jini-office-tabs');
  nav.setAttribute('aria-label', t('Open Office files'));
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
    return await adapter.mount({ ...context, root: panel, route, signal });
  } catch (error) {
    if (signal.aborted) return;
    const failure = typeof error?.code === 'string' && typeof error.message === 'string'
      ? error : { code: 'OFFICE_PAGE_MOUNT_FAILED', message: 'Could not mount the selected Office page.' };
    showStatus(panel, failure, context.t);
  }
}

function outlet({ root, tabs, available, loaders, context, slidesContext }) {
  let active;
  let destroyed = false;
  function destroy() {
    active?.controller.abort();
    active?.dispose?.();
    active = undefined;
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
    const mounted = { controller };
    active = mounted;
    // Only the Slides adapter receives the host's deck deletion ports.
    const pageContext = piece === 'slides' ? { ...context, ...slidesContext } : context;
    const dispose = await openPage({ panel, load: loaders[piece], route: { piece, view: mode, params }, context: { ...pageContext, open: select }, signal: controller.signal });
    // A late adapter only owns its detached panel and must release its resources.
    if (controller.signal.aborted) dispose?.();
    else mounted.dispose = dispose;
  }

  async function select(piece, view, params) {
    for (const [key, tab] of tabs) {
      const selected = key === piece;
      tab.dataset.selected = String(selected);
      tab.setAttribute('aria-current', selected ? 'page' : 'false');
    }
    return open(piece, view, params);
  }
  return { open: select, destroy() { destroyed = true; destroy(); } };
}

function openPage({ panel, load, route, context, signal }) {
  if (!load) {
    showStatus(panel, {
      code: 'OFFICE_PAGE_ADAPTER_UNAVAILABLE',
      message: 'The host has not connected an adapter for this Office page.',
    }, context.t);
    return;
  }
  showStatus(panel, { message: 'Opening Office…' }, context.t);
  return showPage({ panel, route, load, context, signal });
}

export function mountOffice({ root, invoke = unavailableTool }, {
  locale, translate, loaders = {}, disabledPieces = [], initial = {}, deleteDeck, onRequestDelete,
} = {}) {
  const resolvedLocale = pageLocale(root, locale);
  const t = officeTranslator({ locale: resolvedLocale, translate });
  const available = pages.filter(({ piece }) => !disabledPieces.includes(piece));
  const content = element(root, 'div', 'jini-office-content');
  const { nav, tabs } = navigation(root, available, t, (piece) => host.open(piece));
  const defaults = invoke === unavailableTool ? {} : { slides: loadSlidesPage };
  const host = outlet({ root: content, tabs, available, loaders: { ...defaults, ...loaders }, context: { locale: resolvedLocale, t, invoke }, slidesContext: { deleteDeck, onRequestDelete } });
  root.setAttribute('aria-label', t('Office'));
  root.replaceChildren(nav, content);
  return {
    ready: host.open(initial.piece ?? available[0]?.piece, initial.view, initial.params),
    open: host.open,
    destroy() {
      host.destroy();
      root.replaceChildren();
    },
  };
}
