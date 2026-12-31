import type { DesktopUpdateControls, JiniHostUpdaterNamespace } from '../bridge.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value != null && !Array.isArray(value);
}

export function hasFunction(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === 'function';
}

/** Detect optional update actions independently of the host shell and availability check. */
export function desktopUpdateControls({ updater }: { updater: JiniHostUpdaterNamespace | undefined }, _optional = {}) {
  const value = updater?.controls;
  return isControls(value) ? value : undefined;
}

function isControls(value: unknown): value is DesktopUpdateControls {
  return isRecord(value) && ['read', 'subscribe', 'check', 'download', 'install'].every(key => hasFunction(value, key));
}
