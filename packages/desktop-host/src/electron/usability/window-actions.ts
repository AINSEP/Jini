/**
 * Zoom, reload and developer-tools actions on one window, as plain functions and as assistant tools.
 * The host chooses the target, so it can pass the visible guest page where the window holds several.
 * There is no unsaved-changes guard here: `reload()` leaves the page's own `beforeunload` in force.
 */
import type { ToolDescriptor, ToolHandler, ToolPolicy, ToolRegistration } from '@jini-ai/core';

import { ShellError } from '../../shell.js';

/** A window bound to the package's object-argument port convention. */
export interface WindowActionTarget {
  isDestroyed(): boolean;
  webContents?: {
    getZoomLevel(): number;
    setZoomLevel({ level }: { level: number }): void;
    reload(): void;
    openDevTools(): void;
  };
}

export interface ZoomLimits {
  min: number;
  max: number;
}

type Target = { window: WindowActionTarget | undefined };

/** Electron zoom levels: each whole level scales by 1.2, so this is about 40% to 250%. */
const DEFAULT_ZOOM_LIMITS: ZoomLimits = { min: -5, max: 5 };
const ZOOM_STEP = 0.5;

function contentsOf({ window }: Target): NonNullable<WindowActionTarget['webContents']> {
  if (!window || window.isDestroyed() || !window.webContents) throw new ShellError({ message: 'There is no open window to act on.' });
  return window.webContents;
}

function zoomBy({ window, delta }: Target & { delta: number }, { limits = DEFAULT_ZOOM_LIMITS }: { limits?: ZoomLimits } = {}): { zoomLevel: number } {
  const contents = contentsOf({ window });
  const zoomLevel = Math.min(limits.max, Math.max(limits.min, contents.getZoomLevel() + delta));
  contents.setZoomLevel({ level: zoomLevel });
  return { zoomLevel };
}

export function zoomInWindow({ window }: Target, options: { limits?: ZoomLimits } = {}): { zoomLevel: number } {
  return zoomBy({ window, delta: ZOOM_STEP }, options);
}

export function zoomOutWindow({ window }: Target, options: { limits?: ZoomLimits } = {}): { zoomLevel: number } {
  return zoomBy({ window, delta: -ZOOM_STEP }, options);
}

export function resetWindowZoom({ window }: Target): { zoomLevel: number } {
  contentsOf({ window }).setZoomLevel({ level: 0 });
  return { zoomLevel: 0 };
}

export function reloadWindow({ window }: Target): { reloadRequested: true } {
  contentsOf({ window }).reload();
  return { reloadRequested: true };
}

export function openWindowDevTools({ window }: Target, { allowed = false }: { allowed?: boolean } = {}): { opened: true } {
  if (!allowed) throw new ShellError({ message: 'Developer tools are turned off in this app.' });
  contentsOf({ window }).openDevTools();
  return { opened: true };
}

type WindowAction = { descriptor: ToolDescriptor; run: (target: Target) => unknown };

const NO_INPUT = { type: 'object', additionalProperties: false, properties: {} };

const windowZoomInTool = {
  id: 'window_zoom_in', purpose: 'Make the app window content larger.', inputSchema: NO_INPUT, readOnly: false,
  description: 'Zoom the app window in by one step, up to the largest allowed size.\nUse when: The user wants the whole app larger or easier to read.\nDon\'t use when: Making it smaller, use window_zoom_out; returning to normal size, use window_zoom_reset.\nArguments: None.\nReturns: Object with zoomLevel, the new level (0 is normal size).\nSide effects: Changes the size of everything in the window.\nFails when: There is no open window to act on.\nKeywords: zoom in, bigger text, enlarge. Examples: "Make everything bigger".',
} satisfies ToolDescriptor;

const windowZoomOutTool = {
  id: 'window_zoom_out', purpose: 'Make the app window content smaller.', inputSchema: NO_INPUT, readOnly: false,
  description: 'Zoom the app window out by one step, down to the smallest allowed size.\nUse when: The user wants to see more of the app at once.\nDon\'t use when: Making it larger, use window_zoom_in; returning to normal size, use window_zoom_reset.\nArguments: None.\nReturns: Object with zoomLevel, the new level (0 is normal size).\nSide effects: Changes the size of everything in the window.\nFails when: There is no open window to act on.\nKeywords: zoom out, smaller text, shrink. Examples: "Make everything smaller".',
} satisfies ToolDescriptor;

const windowZoomResetTool = {
  id: 'window_zoom_reset', purpose: 'Return the app window to normal size.', inputSchema: NO_INPUT, readOnly: false,
  description: 'Reset the app window zoom to its normal size.\nUse when: The user wants the original size back.\nDon\'t use when: Changing the size by one step, use window_zoom_in or window_zoom_out.\nArguments: None.\nReturns: Object with zoomLevel, always 0.\nSide effects: Changes the size of everything in the window.\nFails when: There is no open window to act on.\nKeywords: reset zoom, normal size, 100%. Examples: "Put the zoom back to normal".',
} satisfies ToolDescriptor;

const windowReloadTool = {
  id: 'window_reload', purpose: 'Reload the app window.', inputSchema: NO_INPUT, readOnly: false,
  description: 'Reload the app window.\nUse when: The page is stuck or out of date and the user wants it loaded again.\nDon\'t use when: The user has typed something that is not saved yet.\nArguments: None.\nReturns: Object with reloadRequested: true. The page may still be loading, or may refuse.\nSide effects: Loads the page again. Anything typed but not saved may be lost; the page can refuse the reload.\nFails when: There is no open window to act on.\nKeywords: refresh, reload page, restart view. Examples: "Refresh the app".',
} satisfies ToolDescriptor;

const windowOpenDevToolsTool = {
  id: 'window_open_dev_tools', purpose: 'Open the developer tools for the app window.', inputSchema: NO_INPUT, readOnly: false,
  description: 'Open the developer tools for the app window.\nUse when: The user wants to inspect the page or read its console.\nDon\'t use when: Reloading a stuck page, use window_reload.\nArguments: None.\nReturns: Object with opened: true.\nSide effects: Opens the developer tools panel. Does not change the page.\nFails when: There is no open window to act on.\nKeywords: dev tools, inspector, console. Examples: "Open the console".',
} satisfies ToolDescriptor;

function windowActions({ limits, allowDevTools }: { limits: ZoomLimits | undefined; allowDevTools: boolean }): WindowAction[] {
  const options = limits ? { limits } : {};
  const actions: WindowAction[] = [
    { descriptor: windowZoomInTool, run: (target) => zoomInWindow(target, options) },
    { descriptor: windowZoomOutTool, run: (target) => zoomOutWindow(target, options) },
    { descriptor: windowZoomResetTool, run: (target) => resetWindowZoom(target) },
    { descriptor: windowReloadTool, run: (target) => reloadWindow(target) },
  ];
  if (!allowDevTools) return actions;
  return [...actions, { descriptor: windowOpenDevToolsTool, run: (target) => openWindowDevTools(target, { allowed: true }) }];
}

/**
 * Assistant tool registrations for the actions above. The host supplies the policy that admits a
 * caller; the developer-tools entry exists only when `allowDevTools` is true.
 */
export function createWindowActionTools(
  { resolveWindow, policy }: { resolveWindow: () => WindowActionTarget | undefined; policy: ToolPolicy },
  { limits, allowDevTools = false }: { limits?: ZoomLimits; allowDevTools?: boolean } = {},
): ToolRegistration[] {
  return windowActions({ limits, allowDevTools }).map(({ descriptor, run }) => {
    const handler: ToolHandler = async () => run({ window: resolveWindow() });
    return { descriptor, handler, policy };
  });
}
