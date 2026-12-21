export default Object.freeze({
  piece: 'stickies',
  title: 'Stickies',
  views: Object.freeze(["board", "window"]),
});

function windowMount(hooks, context) {
  const bridge = hooks.window?.(context.route.params);
  if (!bridge) throw Object.assign(new Error('The host has not connected the pinned sticky window.'), { code: 'missing-capability' });
  return { mode: 'window', ui: hooks.ui, bridge, root: context.root };
}

export function createStickiesPage(hooks = {}) {
  return {
    async mount(context) {
      if (!hooks.ui || !hooks.loadPage) {
        throw Object.assign(new Error('The host has not connected the Stickies board.'), { code: 'missing-capability' });
      }
      const adapter = await hooks.loadPage({ signal: context.signal });
      // Navigation can finish while the host's optional board loads.
      if (context.signal.aborted) return;
      const props = context.route.view === 'window' ? windowMount(hooks, context)
        : { mode: 'board', ui: hooks.ui, root: context.root, focusId: context.route.params?.id };
      return adapter.mountStickies(props);
    },
  };
}
