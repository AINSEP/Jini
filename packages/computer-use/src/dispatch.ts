import type { ComputerTarget, ComputerUseCapabilities } from './contracts.js';
import { runElementAction } from './element-action.js';
import { requiresComputerHandoff } from './policy.js';
import { appSummary, type CallState } from './session-state.js';
import { computerTools, type ComputerTool } from './tools.js';
import { observeWindow, runWindowRead } from './window-read.js';

/** `capabilities` is answered by the service without a session, a lock or an audit row. */
export type SessionTool = Exclude<ComputerTool, 'capabilities'>;

const capabilityFor: Partial<Record<ComputerTool, keyof ComputerUseCapabilities>> = {
  list_apps: 'listApps', list_windows: 'listWindows', screenshot: 'screenshot', snapshot: 'accessibility',
  focus_app: 'focusApp', click: 'click', double_click: 'doubleClick', type: 'type', key: 'key',
  scroll: 'scroll', drag: 'drag', wait_for: 'waitFor', read_clipboard: 'readClipboard',
};

async function dispatchWindowTool(state: CallState, operation: Exclude<SessionTool, 'list_apps' | 'list_windows'>, raw: unknown, target: ComputerTarget) {
  switch (operation) {
    case 'propose_handoff': {
      const { reason } = computerTools.propose_handoff.input.parse(raw);
      return state.handoff(`Finish this step manually (${reason}).`);
    }
    case 'drag':
      computerTools.drag.input.parse(raw);
      return state.handoff('Perform the drag manually. The host cannot verify what a coordinate drag will activate.');
    case 'snapshot': return observeWindow(state, raw, target);
    case 'screenshot':
    case 'focus_app':
    case 'read_clipboard':
    case 'wait_for': return runWindowRead(state, operation, raw, target);
    default: return runElementAction(state, operation, raw, target);
  }
}

async function listGrantedApps({ session, signal }: CallState, raw: unknown) {
  computerTools.list_apps.input.parse(raw);
  const available = new Set((await session.driver.listApps(signal)).map(({ id }) => id));
  return { apps: [...session.apps.values()].filter(({ id }) => available.has(id)).map(appSummary) };
}

async function listGrantedWindows({ session, signal }: CallState, raw: unknown, app: string) {
  computerTools.list_windows.input.parse(raw);
  const windows = await session.driver.listWindows(app, signal);
  return { windows: windows.map(({ id, title }) => ({ id, title: requiresComputerHandoff({ title, complete: false, elements: [] }) ? 'Protected window' : title })) };
}

export async function dispatchComputerTool(state: CallState, operation: SessionTool, raw: unknown) {
  const { session } = state;
  const capability = capabilityFor[operation];
  // Drag only ever hands off to the user, so a driver without it still gets that answer.
  if (capability && !session.driver.capabilities[capability] && operation !== 'drag') {
    throw new Error('The selected provider does not support this operation.');
  }
  if (operation === 'list_apps') return listGrantedApps(state, raw);
  const { app } = computerTools.list_windows.input.parse({ app: (raw as { app?: unknown } | null)?.app });
  if (!session.apps.has(app)) throw new Error('This app has no grant in the current control session.');
  if (operation === 'list_windows') return listGrantedWindows(state, raw, app);
  const target = computerTools.snapshot.input.parse({ app, window: (raw as { window?: unknown } | null)?.window });
  return dispatchWindowTool(state, operation, raw, target);
}
