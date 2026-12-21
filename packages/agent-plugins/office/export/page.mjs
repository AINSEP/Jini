export default Object.freeze({
  piece: 'export',
  title: 'Export',
  views: Object.freeze(["export"]),
});

export function createExportPage({ mountControls } = {}) {
  return {
    mount(context) {
      if (!mountControls) throw Object.assign(new Error('The host has not connected Office export controls.'), { code: 'missing-capability' });
      context.root.classList.add('jini-office-export');
      return mountControls(context);
    },
  };
}
