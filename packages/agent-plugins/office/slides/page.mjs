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

export async function loadSlidesPage() {
  const { mountSlides } = await import('./slides.bundle.mjs');
  return {
    async mount(context) {
      const start = await initialHash(context);
      if (context.signal.aborted) return;
      context.root.classList.add('jini-office-slides-root');
      return mountSlides({ ...context, initialHash: start, translate: context.t }).destroy;
    },
  };
}
