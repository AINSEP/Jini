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

export function isMacOSBackgroundLaunch({ app, argv = process.argv }) {
  return argv.includes('--background') || app.getLoginItemSettings().wasOpenedAtLogin === true;
}

export function bindMacOSNotificationLifecycle({ app, powerMonitor, router, wakeRoutines, report }) {
  const suspend = () => { void router.suspend().catch(report); };
  const resume = () => { void router.start().then(wakeRoutines).catch(report); };
  let allowedToQuit = false;
  let quitting = false;
  function beforeQuit(event) {
    if (allowedToQuit) return;
    // Electron's before-quit event does not await promises, so defer quit until the OS is armed.
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void router.suspend().catch(report).finally(() => {
      allowedToQuit = true;
      app.quit();
    });
  }
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('resume', resume);
  app.on('before-quit', beforeQuit);
  return () => {
    powerMonitor.off('suspend', suspend);
    powerMonitor.off('resume', resume);
    app.off('before-quit', beforeQuit);
  };
}
