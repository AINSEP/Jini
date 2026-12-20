// Wait for a measurable viewport before the engine allocates its canvas.
export function attachGrid({ parent, snapshot, appearance, loadGrid, selection, changed, opened, report, full }) {
  const document = parent.ownerDocument;
  const view = document.defaultView;
  const surface = document.createElement('div');
  surface.className = 'jini-office-spreadsheets__surface';
  surface.dataset.gridSurface = '';
  parent.append(surface);
  let grid;
  let attempted = false;
  let disposed = false;

  async function mount() {
    if (attempted || !parent.clientWidth || !parent.clientHeight) return;
    attempted = true;
    try {
      const mountGrid = await loadGrid();
      if (disposed) return;
      grid = mountGrid({ name: snapshot.title, container: surface, document: snapshot.workbook,
        ...appearance(), full, initialSelection: snapshot.reveal ?? selection.current,
        onChange: changed, onEditing: changed, onSelection: selection.publish });
      opened(grid);
    } catch (error) {
      if (!disposed) report(error);
    }
  }

  const resize = new view.ResizeObserver(mount);
  resize.observe(parent);
  const theme = new view.MutationObserver(() => {
    const { dark, locale } = appearance();
    grid?.setDark(dark);
    grid?.setLocale(locale);
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-color-scheme', 'lang', 'class', 'style'] });
  const media = view.matchMedia('(prefers-color-scheme: dark)');
  const applyTheme = () => grid?.setDark(appearance().dark);
  media.addEventListener('change', applyTheme);
  void mount();
  return () => {
    disposed = true;
    resize.disconnect();
    theme.disconnect();
    media.removeEventListener('change', applyTheme);
    grid?.dispose({});
    surface.remove();
  };
}
