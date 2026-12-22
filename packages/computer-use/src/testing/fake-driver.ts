/** A scriptable in-memory desktop. It records every driver call and touches no real input, capture or clipboard. */
import type { ComputerElement, ComputerImage, ComputerProviderApp, ComputerTarget, ComputerUseCapabilities } from '../contracts.js';
import type { ComputerAction, ComputerUseDriver } from '../driver.js';

export type FakeScreen = {
  apps: ComputerProviderApp[];
  windows: { id: string; title: string }[];
  title: string;
  elements: ComputerElement[];
  complete: boolean;
  image: ComputerImage;
  clipboard: string;
};

export const fakeElement = (id: string, role: string, label: string, extra: Partial<ComputerElement> = {}): ComputerElement =>
  ({ id, role, label, depth: 0, enabled: true, ...extra });

export const fakeCapabilities: ComputerUseCapabilities = {
  screenshot: true, accessibility: true, listApps: true, listWindows: true, focusApp: true, click: true,
  doubleClick: true, type: true, key: true, scroll: true, drag: true, waitFor: true, readClipboard: true,
};

export function fakeScreen(): FakeScreen {
  return {
    apps: [{ id: 'editor', name: 'Notes Editor', identity: 'invalid.example.editor' }],
    windows: [{ id: 'main', title: 'Field notes' }],
    title: 'Field notes',
    elements: [
      fakeElement('draft', 'AXTextField', 'Draft', { textEntry: true }),
      fakeElement('row', 'AXRow', 'East shift'),
      fakeElement('list', 'AXScrollArea', 'Shifts'),
      fakeElement('toggle', 'AXButton', 'Bold'),
    ],
    complete: true,
    image: { mimeType: 'image/png', data: 'aGVsbG8=' },
    clipboard: 'Meet at the blue shelter',
  };
}

export type FakeDriverCall = { method: string; args: unknown[] };

export type FakeComputerDriver = ComputerUseDriver & {
  screen: FakeScreen;
  calls: FakeDriverCall[];
  closed: number;
  /** Runs before each method answers; throw to fail it, or return a promise to hold it open. */
  before: (call: FakeDriverCall) => unknown;
  actions: () => ComputerAction[];
};

export function createFakeComputerDriver({ screen = fakeScreen(), capabilities = fakeCapabilities }: {
  screen?: FakeScreen; capabilities?: ComputerUseCapabilities;
} = {}): FakeComputerDriver {
  async function answer<T>(method: string, args: unknown[], signal: AbortSignal, value: () => T): Promise<T> {
    signal.throwIfAborted();
    const call = { method, args };
    driver.calls.push(call);
    await driver.before(call);
    signal.throwIfAborted();
    return value();
  }
  function inWindow(target: ComputerTarget) {
    if (!driver.screen.apps.some(({ id }) => id === target.app) || !driver.screen.windows.some(({ id }) => id === target.window)) {
      throw new Error('The granted window is unavailable.');
    }
  }
  const windowed = <T>(method: string, target: ComputerTarget, args: unknown[], signal: AbortSignal, value: () => T) =>
    answer(method, [target, ...args], signal, () => { inWindow(target); return value(); });
  const driver: FakeComputerDriver = {
    capabilities, screen, calls: [], closed: 0, before: () => undefined,
    actions: () => driver.calls.filter(({ method }) => method === 'act').map(({ args }) => args[1] as ComputerAction),
    listApps: (signal) => answer('listApps', [], signal, () => driver.screen.apps.map((app) => ({ ...app }))),
    listWindows: (app, signal) => answer('listWindows', [app], signal, () => {
      if (!driver.screen.apps.some(({ id }) => id === app)) throw new Error('The granted desktop app is unavailable.');
      return driver.screen.windows.map((window) => ({ ...window }));
    }),
    screenshot: (target, maxDimension, signal) => windowed('screenshot', target, [maxDimension], signal, () => ({ ...driver.screen.image })),
    snapshot: (target, signal) => windowed('snapshot', target, [], signal, () => ({
      title: driver.screen.title, complete: driver.screen.complete, elements: driver.screen.elements.map((element) => ({ ...element })),
    })),
    focusApp: (target, signal) => windowed('focusApp', target, [], signal, () => undefined),
    act: (target, action, signal) => windowed('act', target, [action], signal, () => undefined),
    readClipboard: (signal) => answer('readClipboard', [], signal, () => driver.screen.clipboard),
    close: () => { driver.closed++; },
  };
  return driver;
}
