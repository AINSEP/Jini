/**
 * Zoom, reload and developer-tools actions on one window, as plain functions and as assistant tools.
 * The host chooses the target, so it can pass the visible guest page where the window holds several.
 * There is no unsaved-changes guard here: `reload()` leaves the page's own `beforeunload` in force.
 */
import type { ToolHandler, ToolPolicy, ToolRegistration } from '@jini-ai/core';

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

type ToolSpec = { id: string; purpose: string; description: string; run: (target: Target) => unknown };

function toolSpecs({ limits, allowDevTools }: { limits: ZoomLimits | undefined; allowDevTools: boolean }): ToolSpec[] {
  const options = limits ? { limits } : {};
  const specs: ToolSpec[] = [
    { id: 'window_zoom_in', purpose: 'Make the app window content larger.', description: 'Zoom the app window in by one step, up to the largest allowed size. Returns the new zoom level.', run: (target) => zoomInWindow(target, options) },
    { id: 'window_zoom_out', purpose: 'Make the app window content smaller.', description: 'Zoom the app window out by one step, down to the smallest allowed size. Returns the new zoom level.', run: (target) => zoomOutWindow(target, options) },
    { id: 'window_zoom_reset', purpose: 'Return the app window to normal size.', description: 'Reset the app window zoom to its normal size.', run: resetWindowZoom },
    { id: 'window_reload', purpose: 'Reload the app window.', description: 'Reload the app window. Anything typed but not saved may be lost; the page can refuse the reload.', run: reloadWindow },
  ];
  if (!allowDevTools) return specs;
  return [...specs, { id: 'window_open_dev_tools', purpose: 'Open the developer tools for the app window.', description: 'Open the developer tools for the app window.', run: (target) => openWindowDevTools(target, { allowed: true }) }];
}

/**
 * Assistant tool registrations for the actions above. The host supplies the policy that admits a
 * caller; the developer-tools entry exists only when `allowDevTools` is true.
 */
export function createWindowActionTools(
  { resolveWindow, policy }: { resolveWindow: () => WindowActionTarget | undefined; policy: ToolPolicy },
  { limits, allowDevTools = false }: { limits?: ZoomLimits; allowDevTools?: boolean } = {},
): ToolRegistration[] {
  return toolSpecs({ limits, allowDevTools }).map(({ id, purpose, description, run }) => {
    const handler: ToolHandler = async () => run({ window: resolveWindow() });
    return { descriptor: { id, purpose, description, inputSchema: { type: 'object', additionalProperties: false, properties: {} }, readOnly: false }, handler, policy };
  });
}
