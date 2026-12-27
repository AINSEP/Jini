export default Object.freeze({
  piece: 'slides',
  title: 'Slides',
  views: Object.freeze(["list", "editor", "presenter", "audience"]),
});

async function initialHash({ route, invoke }) {
  const ref = route.params?.ref;
  if (!ref || route.view === 'list') return '#/slides';
  if (route.view === 'editor') return `#/slides/${encodeURIComponent(ref)}`;
  // The existing tool resolves aliases and defaults the presenter to the first slide.
  const { route: hash } = await invoke('deck.present', { id: ref, mode: route.view, slideId: route.params?.slideId });
  return hash;
}

function slidesListImport(context) {
  const { root, importPicker, open, signal, t } = context;
  const status = root.ownerDocument.createElement('p');
  status.hidden = true;
  status.setAttribute('role', 'alert');
  const controls = importPicker?.(context, async work => {
    status.hidden = true;
    try {
      await work();
      if (!signal.aborted) await open('slides', 'list');
    } catch {
      // Storage errors can carry local paths. Show the list's generic failure message.
      status.textContent = t('Files could not be imported.');
      status.hidden = false;
    }
  }) ?? [];
  if (!controls.length) return root;
  const bar = root.ownerDocument.createElement('div');
  bar.className = 'jini-office-toolbar';
  bar.append(...controls);
  const content = root.ownerDocument.createElement('div');
  root.append(bar, status, content);
  return content;
}

function shellDeckOpener(openFile) {
  if (!openFile) return {};
  return { openDeck: (ref, title) => { void openFile({ piece: 'slides', view: 'editor', ref, title }); } };
}

export async function loadSlidesPage() {
  const { mountSlides } = await import('./slides.bundle.mjs');
  return {
    async mount(context) {
      const start = await initialHash(context);
      if (context.signal.aborted) return;
      context.root.classList.add('jini-office-slides-root');
      const root = context.route.view === 'list' ? slidesListImport(context) : context.root;
      return mountSlides({ ...context, root, initialHash: start, translate: context.t,
        ui: { ...context.ui, ...shellDeckOpener(context.openFile) } }).destroy;
    },
  };
}
