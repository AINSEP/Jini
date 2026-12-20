import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function nativeRequest() {
  if (process.platform !== 'darwin') {
    throw Object.assign(new Error('NOTIFY_MACOS_UNAVAILABLE: native notifications require macOS'), { code: 'NOTIFY_MACOS_UNAVAILABLE' });
  }
  try {
    return require(`./prebuilds/darwin-${process.arch}/scheduler-notify.node`).request;
  } catch (cause) {
    throw Object.assign(new Error('NOTIFY_MACOS_ADDON_MISSING: install the native addon for this Mac architecture', { cause }), { code: 'NOTIFY_MACOS_ADDON_MISSING' });
  }
}

export function createMacOSChannel({ request = nativeRequest(), appName = 'this app' } = {}) {
  const invoke = async (operation, payload) => JSON.parse(await request(operation, JSON.stringify(payload ?? null)));
  let permission;
  async function authorize() {
    const state = await invoke('authorization');
    // Prompt at the first actual reminder and share the request across concurrent deliveries.
    if (state === 'not-determined') {
      permission ??= invoke('authorize').finally(() => { permission = undefined; });
      if (await permission) return;
      throw Object.assign(new Error('NOTIFY_PERMISSION_DENIED: enable notifications in System Settings'), { code: 'NOTIFY_PERMISSION_DENIED' });
    }
    if (state === 'denied') throw Object.assign(new Error('NOTIFY_PERMISSION_DENIED: enable notifications in System Settings'), { code: 'NOTIFY_PERMISSION_DENIED' });
  }
  return {
    id: 'macos',
    permissionText: `macOS notifications are off for ${appName}. Turn them on in System Settings > Notifications > ${appName}.`,
    capabilities: { deliverNow: true, scheduleAhead: { maxPending: 64 }, survivesAppClosed: true, survivesReboot: true,
      reportsDelivered: true, remote: false, exactTiming: true },
    authorization: () => invoke('authorization'),
    async deliver(notice) {
      await authorize();
      const { delivered } = await invoke('list');
      if (!delivered.includes(notice.key)) await invoke('add', notice);
      return { ref: notice.key };
    },
    async scheduleAhead(items) {
      await authorize();
      for (const item of items) await invoke('add', item);
    },
    cancel: keys => invoke('cancel', keys),
    list: () => invoke('list'),
    setLoginItem: enabled => invoke('loginItem', enabled),
  };
}
