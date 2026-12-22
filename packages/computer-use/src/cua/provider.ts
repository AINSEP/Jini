/** `ComputerUseDriver` over Cua Driver. Every read and input is bound to the requested process and window. */
import { createHash, randomUUID } from 'node:crypto';
import type { ComputerImage, ComputerProviderApp, ComputerTarget, ComputerUseCapabilities } from '../contracts.js';
import type { ComputerAction, ComputerActionTarget, ComputerUseDriver } from '../driver.js';
import type { ComputerProviderEntry } from '../ports.js';
import { openCuaClient, type CuaOptions } from './mcp-client.js';
import { parseCuaSnapshot, short } from './snapshot.js';
import { bindWebsiteLogin, type CuaScope } from './website-login.js';

const mac = process.platform === 'darwin';
const supportedDesktop = mac || process.platform === 'win32';

export const cuaCapabilities: ComputerUseCapabilities = {
  screenshot: supportedDesktop, accessibility: supportedDesktop, listApps: supportedDesktop, listWindows: supportedDesktop,
  focusApp: supportedDesktop, click: supportedDesktop, doubleClick: supportedDesktop, type: supportedDesktop,
  key: mac, scroll: mac, drag: supportedDesktop, waitFor: supportedDesktop, readClipboard: supportedDesktop,
};

export const cuaProviderEntry: ComputerProviderEntry = { id: 'cua', label: 'Cua Driver', implemented: true, capabilities: cuaCapabilities };

export type CuaDriverOptions = CuaOptions & {
  /** Process that is never listed or granted. Defaults to this process. */
  excludedPid?: number;
};

type AppRow = { running?: unknown; pid?: unknown; name?: unknown; bundle_id?: unknown; launch_path?: unknown } | null;
type WindowRow = {
  pid?: unknown; window_id?: unknown; is_on_screen?: unknown; layer?: unknown; minimized?: unknown;
  on_current_space?: unknown; kind?: unknown; title?: unknown;
} | null;
type CuaApp = ComputerProviderApp & { pid: number };

const opaqueId = (value: string) => createHash('sha256').update(value).digest('hex');
const validWindowId = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0) || (typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value));
const sameWindow = (data: Record<string, unknown>, scope: CuaScope) => data.pid === scope.pid && String(data.window_id) === String(scope.window_id);

function grantableApp(app: AppRow, excludedPid: number): CuaApp[] {
  if (!app || app.running !== true || !Number.isSafeInteger(app.pid) || (app.pid as number) < 1 ||
      app.pid === excludedPid || typeof app.name !== 'string') return [];
  const identity = [app.bundle_id, app.launch_path].filter((value): value is string => typeof value === 'string' && value.length > 0);
  if (!identity.length) return [];
  const key = opaqueId(JSON.stringify([app.pid, ...identity]));
  return [{ id: key, name: short(app.name), identity: identity.join(' '), pid: app.pid as number }];
}

const usableWindow = (window: WindowRow, pid: number): window is NonNullable<WindowRow> => window?.pid === pid &&
  window.is_on_screen === true && window.layer === 0 && !window.minimized && window.on_current_space !== false &&
  window.kind !== 'window_sharing_indicator' && validWindowId(window.window_id);

function elementToken(target: ComputerActionTarget) {
  if (target.kind !== 'element') throw new Error('Cua Driver input needs an accessibility element.');
  return { element_token: target.id };
}

function actionCall(action: ComputerAction): [string, Record<string, unknown>] {
  switch (action.kind) {
    case 'click': return ['click', elementToken(action.target)];
    case 'double_click': return ['double_click', elementToken(action.target)];
    case 'type': return ['type_text', { ...elementToken(action.target), text: action.text }];
    case 'key': return ['press_key', { ...elementToken(action.target), key: action.key }];
    case 'scroll': return ['scroll', { ...elementToken(action.target), direction: action.direction, amount: action.amount }];
    // Window-local coordinates: this driver keeps no frames, so the frame name is not sent.
    case 'drag': return ['drag', { from_x: action.target.x, from_y: action.target.y, to_x: action.to.x, to_y: action.to.y }];
  }
}

/** The window-bound reads shared by the driver and the website sign-in flow. */
function bindCuaWindows({ client, excludedPid }: { client: ReturnType<typeof openCuaClient>; excludedPid: number }) {
  const session = randomUUID();
  const call = (name: string, args: Record<string, unknown>, signal: AbortSignal) => client.call(name, { ...args, session }, signal);

  async function applications(signal: AbortSignal) {
    const { data } = await call('list_apps', {}, signal);
    if (!Array.isArray(data.apps)) throw new Error('Cua Driver returned an invalid app inventory.');
    return (data.apps as AppRow[]).flatMap((app) => grantableApp(app, excludedPid));
  }
  async function windows(app: string, signal: AbortSignal) {
    const record = (await applications(signal)).find(({ id }) => id === app);
    if (!record) throw new Error('The granted desktop app is unavailable. Refresh the app list and start a new session.');
    const { data } = await call('list_windows', { pid: record.pid, on_screen_only: true }, signal);
    if (!Array.isArray(data.windows)) throw new Error('Cua Driver returned an invalid window inventory.');
    return (data.windows as WindowRow[]).filter((window) => usableWindow(window, record.pid)) as NonNullable<WindowRow>[];
  }
  async function scope(target: ComputerTarget, signal: AbortSignal): Promise<CuaScope> {
    const row = (await windows(target.app, signal)).find(({ window_id }) => String(window_id) === target.window);
    if (!row) throw new Error('The granted window is unavailable.');
    return { pid: row.pid as number, window_id: row.window_id };
  }
  async function windowState(target: ComputerTarget, options: Record<string, unknown>, signal: AbortSignal) {
    const requested = await scope(target, signal);
    const result = await call('get_window_state', { ...requested, ...options }, signal);
    if (!sameWindow(result.data, requested)) throw new Error('The driver could not confirm the requested window.');
    return result;
  }
  async function snapshot(target: ComputerTarget, signal: AbortSignal) {
    const { data } = await windowState(target, { include_screenshot: false, tree_format: 'elements', max_elements: 300,
      max_depth: 40, timeout_ms: 1800 }, signal);
    return parseCuaSnapshot(data, mac);
  }
  async function input(name: string, target: ComputerTarget, args: Record<string, unknown>, signal: AbortSignal) {
    const requested = await scope(target, signal);
    await call(name, { ...requested, delivery_mode: 'background', ...args }, signal);
  }
  return { call, applications, windows, scope, windowState, snapshot, input };
}

async function capture({ windowState }: ReturnType<typeof bindCuaWindows>, target: ComputerTarget, maxDimension: number, signal: AbortSignal): Promise<ComputerImage> {
  const { content } = await windowState(target, { include_accessibility_tree: false, include_screenshot: true,
    max_dimension: maxDimension, max_image_dimension: maxDimension, display_only: true }, signal);
  const image = content.find(({ type, mimeType }) => type === 'image' && (mimeType === 'image/png' || mimeType === 'image/jpeg'));
  if (!image || typeof image.data !== 'string') throw new Error('Window capture is unavailable. Check Screen Recording permissions.');
  return { mimeType: image.mimeType as ComputerImage['mimeType'], data: image.data };
}

export function createCuaDriver({ excludedPid = process.pid, ...options }: CuaDriverOptions): ComputerUseDriver {
  const client = openCuaClient(options);
  const bound = bindCuaWindows({ client, excludedPid });
  const { call, applications, windows, scope, snapshot, input } = bound;
  return {
    capabilities: cuaCapabilities,
    ...bindWebsiteLogin({ call, scope, snapshot, input }),
    async listApps(signal) {
      if (mac) {
        const { data } = await call('check_permissions', { prompt: false }, signal);
        if (data.accessibility !== true || data.screen_recording !== true) {
          throw new Error('Allow Cua Driver in Accessibility and Screen Recording in System Settings.');
        }
      }
      return applications(signal);
    },
    listWindows: async (app, signal) => (await windows(app, signal)).map((row) => ({ id: String(row.window_id), title: short(row.title) })),
    screenshot: (target, maxDimension, signal) => capture(bound, target, maxDimension, signal),
    snapshot,
    async focusApp(target, signal) {
      await call('bring_to_front', await scope(target, signal), signal);
    },
    async act(target, action, signal) {
      const [name, args] = actionCall(action);
      await input(name, target, args, signal);
    },
    async readClipboard(signal) {
      const { data } = await call('clipboard_read', { include_text: true }, signal);
      return short(data.text, 4000);
    },
    close: client.close,
  };
}
