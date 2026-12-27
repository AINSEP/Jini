import { button, element } from './file-controls.mjs';

const maxTabs = 30;
export const fileViews = Object.freeze({ docs: 'editor', spreadsheets: 'editor', slides: 'editor', pdf: 'viewer', notes: 'editor' });
const fileKey = ({ piece, view, params }) => {
  // Presenter, signing and other auxiliary routes aren't separate open files.
  const ref = params?.ref ?? params?.id;
  if (!Object.hasOwn(fileViews, piece) || fileViews[piece] !== view || !ref) return undefined;
  return JSON.stringify([piece, ref]);
};

function picker(root, t, formats, onPick, signal) {
  const input = element(root, 'input', '');
  input.type = 'file';
  input.hidden = true;
  input.multiple = true;
  input.accept = formats;
  input.setAttribute('aria-label', t('Import files'));
  const pick = button(root, 'jini-office-button', t('Import files'), () => input.click());
  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    // File inputs reset after each batch so a failed import can be retried with the same files.
    if (!files.length || signal.aborted) return;
    pick.disabled = true;
    try { await onPick(files); }
    finally { pick.disabled = false; }
  }, { signal });
  return [pick, input];
}

export function importPicker({ root, t, route, signal, importFiles }, run) {
  const adapter = importFiles?.[route.piece];
  // Only show an import control once the host has connected storage for this format.
  if (!adapter) return [];
  return picker(root, t, adapter.accept, files => run(() => adapter.import(files, signal)), signal);
}

function addChoices({ root, t, available, importFiles, signal, onImport }) {
  const panel = element(root, 'div', 'jini-office-frame-menu');
  for (const { piece, title } of available) {
    const adapter = importFiles[piece];
    if (!adapter) continue;
    const group = element(root, 'div', 'jini-office-frame-import');
    group.append(element(root, 'span', '', t(title)), ...picker(root, t, adapter.accept,
      files => onImport(piece, files, adapter), signal));
    panel.append(group);
  }
  return panel;
}

function fileNodes({ root, t, entries, current, open }) {
  return Array.from(entries, ([key, route]) => {
    const tab = button(root, 'jini-office-tab jini-office-file-tab', route.title, () => { void open(route); });
    const active = key === current;
    tab.title = route.title;
    tab.dataset.selected = String(active);
    if (active) tab.setAttribute('aria-current', 'page');
    return tab;
  });
}

function menus(root, t, folders, add) {
  const links = [
    [folders, button(root, 'jini-office-tab', t('Folders'))],
    [add, button(root, 'jini-office-tab', t('Add'))],
  ];
  function show(panel) {
    for (const [target, control] of links) {
      target.hidden = target !== panel;
      control.setAttribute('aria-expanded', String(!target.hidden));
    }
  }
  show();
  for (const [panel, control] of links) {
    control.hidden = !panel.childElementCount;
    control.addEventListener('click', () => show(panel.hidden ? panel : undefined));
  }
  return { controls: links.map(([, control]) => control), close: () => show() };
}

export function createFileFrame({ root, t, available, folders, open, importFiles, signal }) {
  const nav = element(root, 'nav', 'jini-office-tabs');
  nav.setAttribute('aria-label', t('Open Office files'));
  const notice = element(root, 'p', 'jini-office-status');
  notice.hidden = true;
  const entries = new Map();
  let current;
  let generation = 0;
  const add = addChoices({ root, t, available, importFiles, signal, onImport });
  const { controls, close } = menus(root, t, folders, add);
  nav.append(...controls);

  const stillHere = at => generation === at && !signal.aborted;

  async function onImport(piece, files, adapter) {
    const at = generation;
    clearNotice();
    try {
      const imported = await adapter.import(files, signal);
      // The user may have moved on while the host was saving files.
      if (!stillHere(at)) return;
      const routes = (imported ?? []).map(({ ref, title }) => ({ piece, view: fileViews[piece], params: { ref }, title }));
      for (const route of routes) remember(route);
      const target = routes.at(-1);
      if (target) await open(target);
    } catch (error) {
      if (!stillHere(at)) return;
      notice.textContent = error?.message || t('Files could not be imported.');
      notice.setAttribute('role', 'alert');
      notice.hidden = false;
    }
  }

  function clearNotice() {
    // Only a visible import failure is an alert. A hidden slot must not be picked up as the page error.
    notice.removeAttribute('role');
    notice.hidden = true;
  }

  function remember(route) {
    const key = fileKey(route);
    if (!key) return;
    const previous = entries.get(key);
    // Keep a named tab when a later route omits the name.
    const page = available.find(page => page.piece === route.piece);
    if (!page) return;
    entries.set(key, { ...route, title: route.title ?? previous?.title ?? t(page.title) });
    // Evict the oldest tab at the cap. The route being opened is always kept.
    if (entries.size > maxTabs) entries.delete(entries.keys().next().value);
    return key;
  }

  function redraw() {
    const tabs = fileNodes({ root, t, entries, current, open });
    // Close affects only the current tab. Navigation still uses the editor's save-on-leave path.
    const active = entries.get(current);
    if (active) tabs.push(button(root, 'jini-office-tab', t('Close file'), () => {
      entries.delete(current);
      void open({ piece: active.piece });
    }));
    nav.replaceChildren(...controls, ...tabs);
  }

  return {
    elements: [nav, folders, add, notice],
    select(route) {
      generation += 1;
      close();
      clearNotice();
      current = remember(route);
      redraw();
    },
    state() {
      return [...entries].map(([key, { piece, view, params, title }]) => ({ piece, view, ref: params.ref ?? params.id, title, active: key === current }));
    },
  };
}
