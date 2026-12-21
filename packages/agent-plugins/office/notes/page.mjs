export default Object.freeze({
  piece: 'notes',
  title: 'Notes',
  views: Object.freeze(["list", "editor"]),
});

export function createNotesPage(hooks = {}) {
  return {
    async mount(context) {
      if (!hooks.bridge || !hooks.ui || !hooks.loadPage) {
        throw Object.assign(new Error('The host has not connected the Notes editor.'), { code: 'missing-capability' });
      }
      const adapter = await hooks.loadPage({ signal: context.signal });
      // Navigation can finish while the host's optional editor loads.
      if (context.signal.aborted) return;
      return adapter.mountNotes({
        root: context.root,
        bridge: hooks.bridge,
        ui: { ...hooks.ui, useRecordId: () => context.route.params?.id },
      });
    },
  };
}
