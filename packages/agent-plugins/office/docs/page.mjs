import { exportWarnings } from '../ui/export-warnings.mjs';
import { mountFileList } from '../ui/file-list.mjs';

export default Object.freeze({
  piece: 'docs',
  title: 'Docs',
  views: Object.freeze(['list', 'editor']),
});

function node(root, tag, className, value) {
  const element = root.ownerDocument.createElement(tag);
  element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function coded(code, message) {
  return Object.assign(new Error(message), { code });
}

function button(context, label, action) {
  const element = node(context.root, 'button', 'jini-office-docs-action', context.t(label));
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

// Hosts that provide only some document tools name them, and the controls for the others are left out.
function listActions(invoke, tools) {
  // Opt-in: a host that names no tools keeps a list with no buttons that could fail.
  const has = name => tools?.includes(name) ?? false;
  const call = (name, input, signal) => invoke(name, input, { signal });
  // The tool schemas take the document UUID, which `ref` need not be.
  const target = row => ({ id: row.id ?? row.officeId ?? row.ref, revision: row.revision });
  const trash = trashed => (row, signal) => call('doc_trash', { ...target(row), trashed }, signal);
  return {
    ...(has('doc_create') && { create: (title, signal) => call('doc_create', { title }, signal) }),
    ...(has('doc_rename') && { rename: (row, title, signal) => call('doc_rename', { ...target(row), title }, signal) }),
    ...(has('doc_duplicate') && { duplicate: (row, signal) => call('doc_duplicate', target(row), signal) }),
    ...(has('doc_trash') && { trash: trash(true), restore: trash(false) }),
  };
}

function mountList(context, tools) {
  const { invoke, route } = context;
  return mountFileList(context, {
    piece: 'docs', kind: 'doc', query: route.params?.query ?? {},
    list: (query, signal) => invoke('doc_list', query, { signal }),
    actions: listActions(invoke, tools),
    // The document tools are revision-checked. A row without a revision cannot be changed safely.
    canChange: row => Number.isInteger(row.revision),
  });
}

function sameTarget(left, right) {
  return left.ref === right.ref && left.node === right.node;
}

function checkCancellation(signal, requestSignal) {
  if (signal.aborted || requestSignal?.aborted) throw coded('cancelled', 'The document request was cancelled.');
}

function connectedEditor({ editor, state, target, signal, save }) {
  const read = () => {
    const draft = editor.read();
    if (!draft) return;
    const { selection, ...snapshot } = draft;
    return { ...snapshot, ...(selection && { selection }), storedRevision: state.snapshot.revision, dirty: state.dirty };
  };

  async function request(operation, requestSignal) {
    checkCancellation(signal, requestSignal);
    if (!available(operation.address)) return;
    const snapshot = read();
    if (!snapshot || operation.type === 'read') return snapshot;
    if (operation.type === 'update') return editor.update(operation.revision, operation.html) ? read() : undefined;
    return saveLive(operation, snapshot);
  }

  function available(address) {
    // The stored snapshot owns the document until review or a write finishes.
    return sameTarget(address, target) && !state.snapshot.pending && !state.busy && !state.incoming;
  }

  async function saveLive(operation, snapshot) {
    if (operation.storedRevision !== snapshot.storedRevision) return;
    if (operation.revision !== undefined && operation.revision !== snapshot.revision) return;
    if (state.dirty) await save(snapshot.html, false);
    return read();
  }
  return request;
}

function editorControls(context, actions) {
  const { root, t } = context;
  const bar = node(root, 'div', 'jini-office-docs-actions');
  const review = button(context, 'Suggestion mode', () => {
    review.setAttribute('aria-pressed', String(!reviewing()));
  });
  review.setAttribute('aria-pressed', 'false');
  const reviewing = () => review.getAttribute('aria-pressed') === 'true';
  const save = button(context, 'Save document', () => actions.run(() => actions.save(reviewing())));
  const accept = button(context, 'Accept suggestions', () => actions.run(actions.accept));
  const undo = button(context, 'Undo edit', () => actions.run(actions.undo));
  const reload = button(context, 'Load latest and discard unsaved changes', actions.reload);
  const menu = node(root, 'details', 'jini-office-docs-file-menu');
  menu.append(node(root, 'summary', 'jini-office-docs-file-action', t('File actions')));
  const downloads = ['docx', 'pdf', 'md', 'html'].map(format =>
    button(context, 'Export ' + format.toUpperCase(), () => actions.run(() => actions.download(format))));
  const print = button(context, 'Print preview', () => actions.run(actions.print));
  print.hidden = !actions.print;
  const input = node(root, 'input', 'jini-office-docs-import');
  input.type = 'file';
  input.accept = '.doc,.docx,.md,.txt';
  input.hidden = true;
  input.setAttribute('aria-label', t('Choose a Word, Markdown or text file'));
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void actions.run(() => actions.importWord(file));
  });
  const importWord = button(context, 'Import file', () => input.click());
  importWord.hidden = !actions.importWord;
  menu.append(importWord, input, ...downloads, print);
  bar.append(review, save, accept, undo, reload, menu);
  return { bar, menu, review, reviewing, save, accept, undo, reload, downloads, print, printAction: actions.print, importWord };
}

function refreshControls(controls, state, status, t) {
  const { snapshot, busy, dirty, incoming } = state;
  const pending = snapshot.pending > 0;
  const blocked = busy || Boolean(incoming);
  controls.review.disabled = blocked || pending;
  controls.save.disabled = blocked || (!dirty && !pending);
  controls.accept.hidden = !pending;
  controls.accept.disabled = blocked || dirty;
  controls.undo.hidden = !snapshot.canUndo;
  controls.undo.disabled = blocked || dirty;
  controls.reload.hidden = !incoming;
  const fileActionsBlocked = blocked || dirty;
  for (const download of controls.downloads) download.disabled = fileActionsBlocked;
  controls.print.disabled = fileActionsBlocked;
  controls.importWord.disabled = fileActionsBlocked || pending;
  status.textContent = [editorStatus(state, t), ...state.exportWarnings.map(warning => t(warning))].filter(Boolean).join(' ');
}

function editorStatus({ incoming, snapshot, dirty }, t) {
  if (incoming) return t('A newer revision is available.');
  if (snapshot.pending) return snapshot.pending + ' ' + t(snapshot.pending === 1 ? 'suggestion' : 'suggestions');
  return dirty ? t('Unsaved changes') : '';
}

function mountDocument(context, hooks, target, snapshot, adapter) {
  const { root, signal, t, onLeaveSave, guardClose } = context;
  const state = { snapshot, busy: false, writing: undefined, dirty: false, edits: 0, incoming: undefined, exportWarnings: [] };
  const frame = node(root, 'section', 'jini-office-docs jini-office-docs-embedded-document');
  const title = node(root, 'h2', 'jini-office-docs-title', snapshot.title);
  const status = node(root, 'p', 'jini-office-docs-status');
  const surface = node(root, 'div', 'jini-office-docs-editor');
  status.setAttribute('role', 'status');

  let shownChrome;
  function update() {
    frame.dataset.suggested = String(state.snapshot.pending > 0);
    title.textContent = state.snapshot.title;
    refreshControls(controls, state, status, t);
    const signature = chromeSignature();
    if (signature === shownChrome) return;
    shownChrome = signature;
    editor.setChrome?.(chrome());
  }

  function chromeSignature() {
    return JSON.stringify([controls.save.disabled, controls.review.disabled, controls.reviewing(), controls.undo.hidden || controls.undo.disabled,
      controls.print.disabled, controls.importWord.disabled, status.textContent]);
  }

  // The editor draws the menu row. Each action is offered only when it can run now.
  function chrome() {
    return { status: status.textContent, ...editChrome(), ...fileChrome(), ...hostChrome() };
  }

  function editChrome() {
    return {
      ...(!controls.undo.hidden && !controls.undo.disabled && { undoSaved: () => controls.undo.click() }),
      ...(!controls.save.disabled && { save: () => controls.save.click() }),
      ...(!controls.review.disabled && { suggestion: { pressed: controls.reviewing(), toggle: () => { controls.review.click(); update(); } } }),
    };
  }

  function fileChrome() {
    const files = !controls.print.disabled;
    return {
      ...(files && hooks.delivery && { exportFile: format => void run(() => download(format)) }),
      ...(files && controls.printAction && { printPreview: () => controls.print.click() }),
      ...(!controls.importWord.disabled && hooks.importInto && { importFile: file => void run(() => importWord(file)) }),
    };
  }

  function hostChrome() {
    const offered = ['rename', 'duplicate', 'trash'].filter(name => hooks.fileActions?.[name]);
    return Object.fromEntries(offered.map(name => [name, () => void run(() => hooks.fileActions[name](target, state.snapshot))]));
  }

  function replace(next) {
    if (signal.aborted) return;
    // A concurrent storage notification can arrive while an earlier write is completing.
    if (state.incoming && state.incoming.revision > next.revision) next = state.incoming;
    state.snapshot = next;
    state.incoming = undefined;
    state.dirty = false;
    editor.render(next.html, next.pending > 0);
    update();
  }

  function onSnapshot(next) {
    // Do not overwrite local keystrokes or accept an out-of-order notification.
    if (next.revision <= Math.max(state.snapshot.revision, state.incoming?.revision ?? 0)) return;
    if (state.dirty || state.busy) { state.incoming = next; update(); return; }
    replace(next);
  }

  async function save(html, review) {
    // A saved suggestion can be persisted without creating a new editor edit or accepting it.
    if (state.snapshot.pending && !state.dirty) {
      replace(await hooks.docs.save(revision()));
      return;
    }
    replace(await edit(html, review));
  }

  async function edit(html, review) {
    return hooks.docs.edit({ ...revision(), suggestion: review, patch: { op: 'doc.edit', html, review } });
  }

  /** Saves the edits the user leaves behind. Unsaved edits block every other action, so a running write is their save. */
  function saveOnLeave() {
    if (!state.dirty) return;
    const saving = state.writing ?? edit(editor.read().html, controls.reviewing());
    saving.catch(() => {});
    onLeaveSave?.(saving, { id: target.ref, title: state.snapshot.title });
  }

  /** Saves before the window closes. As above, a running write is the save of an unsaved edit. */
  function saveOnClose() {
    return state.writing ?? run(() => save(editor.read().html, controls.reviewing()));
  }

  function close() {
    try { saveOnLeave(); }
    finally { editor.destroy(); }
  }

  function revision() {
    return { ...target, expectedRevision: state.snapshot.revision };
  }

  async function write(action) {
    state.busy = true;
    state.exportWarnings = [];
    editor.setReadOnly?.(true);
    update();
    try {
      state.writing = Promise.resolve(action());
      return await state.writing;
    } finally {
      state.busy = false;
      state.writing = undefined;
      if (!signal.aborted) {
        editor.setReadOnly?.(state.snapshot.pending > 0);
        update();
      }
    }
  }

  async function run(action) {
    if (state.busy || signal.aborted) return;
    try {
      await write(action);
    } catch (error) {
      if (signal.aborted) return;
      status.dataset.code = error?.code ?? 'OFFICE_DOC_COMMAND_FAILED';
      status.textContent = t(error?.code ? error.message : 'The Office document command failed.');
    }
  }

  async function download(format) {
    if (!hooks.delivery) throw coded('missing-capability', 'The host has not connected file delivery.');
    const file = await hooks.docs.export({ ...revision(), format });
    state.exportWarnings = exportWarnings(file, await hooks.delivery.download(file, signal));
  }

  async function importWord(file) {
    const imported = await hooks.importInto({ ...revision(), file: {
      name: file.name, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()),
    }, signal });
    replace(imported);
  }

  const controls = editorControls(context, {
    run, download,
    print: hooks.print && (() => hooks.print({ ...revision(), html: state.snapshot.html, title: state.snapshot.title, signal })),
    importWord: hooks.importInto && importWord,
    save: review => save(editor.read().html, review),
    accept: async () => replace(await hooks.docs.accept(revision())),
    undo: async () => replace(await hooks.docs.undo(revision())),
    reload: () => { if (state.incoming) replace(state.incoming); },
  });
  frame.append(title, controls.bar, status, surface);
  root.append(frame);
  const editor = adapter.mountEditor({
    root: surface, html: snapshot.html, label: snapshot.title + ' ' + t('content'),
    readOnly: snapshot.pending > 0, translate: t,
    Glyph: hooks.Glyph, imageSource: hooks.imageSource,
    onChange() { state.edits += 1; state.dirty = true; update(); },
    onSelection(selection) { hooks.onSelection?.({ target, selection }); },
    mentions: hooks.mentions, twitchParent: hooks.twitchParent,
  });
  // An editor that draws the menu row takes over these controls. Accepting and reloading stay here.
  if (editor.setChrome) for (const element of [controls.review, controls.save, controls.undo, controls.menu]) element.classList.add('is-in-menu-row');
  update();
  frame.addEventListener('focusin', () => hooks.activate?.(target));
  const unsubscribe = hooks.subscribe?.(target, onSnapshot);
  const request = connectedEditor({ editor, state, target, signal, save: html => write(() => save(html, false)) });
  const disconnect = hooks.connectLive?.(target, request);
  const unguard = guardClose?.({ unsaved: () => state.dirty, version: () => state.edits, save: saveOnClose });
  return () => { unguard?.(); disconnect?.(); unsubscribe?.(); close(); };
}

export function createDocsPage(hooks = {}) {
  return {
    async mount(context) {
      const { route, signal } = context;
      if (route.view === 'list') return mountList(context, hooks.tools);
      const target = route.params;
      if (!target?.ref) throw coded('not-found', 'Choose a document to open.');
      if (!hooks.docs || !hooks.loadEditor) throw coded('missing-capability', 'The host has not connected a document editor.');
      const [snapshot, adapter] = await Promise.all([hooks.docs.open(target), hooks.loadEditor({ signal })]);
      if (!signal.aborted) return mountDocument(context, hooks, target, snapshot, adapter);
    },
  };
}
