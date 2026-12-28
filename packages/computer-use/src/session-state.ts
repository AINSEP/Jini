import type { ComputerProviderApp, ComputerSnapshot, ComputerTarget } from './contracts.js';
import type { ComputerUseDriver } from './driver.js';
import { requiresComputerHandoff } from './policy.js';

/** Host-owned native controls: the stop banner or hotkey, and one-time clipboard approval. */
export type ComputerControls = {
  hotkey: string;
  show(input: { stop: () => void }): Promise<() => void>;
  /** `context` is whatever the host passed to `run`, e.g. a way to ask for approval in a chat. */
  approveClipboard(signal: AbortSignal, context?: unknown): Promise<boolean>;
};

/** The host owns this signal and aborts it when the chat run reaches any terminal state. */
export type ComputerRunScope = { readonly id: string; readonly signal: AbortSignal };

export type ComputerSession = {
  run?: ComputerRunScope | undefined;
  controller: AbortController; driver: ComputerUseDriver; apps: Map<string, ComputerProviderApp>;
  snapshots: Map<string, ComputerSnapshot>; closeBanner?: () => void;
};

export type CallState = {
  session: ComputerSession; signal: AbortSignal; capture: (target: ComputerTarget) => Promise<void>;
  waitThroughProtectedScreens: boolean;
  handoff: (reason: string) => never; dispatched: () => void;
  approveClipboard: (signal: AbortSignal) => Promise<boolean>;
};

export const appSummary = ({ id, name }: ComputerProviderApp) => ({ id, name });
export const windowKey = ({ app, window }: ComputerTarget) => app + '/' + window;

export function remember(session: ComputerSession, target: ComputerTarget, snapshot: ComputerSnapshot) {
  const key = windowKey(target);
  session.snapshots.delete(key);
  session.snapshots.set(key, snapshot);
  if (session.snapshots.size > 12) session.snapshots.delete(session.snapshots.keys().next().value!);
  return { title: snapshot.title, complete: snapshot.complete, elements: snapshot.elements.slice(0, 300).map(({ id, parent, depth, role, label, description, value }) =>
    ({ ...(id ? { id } : {}), parent, depth, role, label, description, value })) };
}

export async function inspect({ session, signal, handoff }: CallState, target: ComputerTarget, refused = '') {
  const snapshot = await session.driver.snapshot(target, signal);
  signal.throwIfAborted();
  if (requiresComputerHandoff(snapshot)) handoff(refused + 'A protected screen was detected.');
  return snapshot;
}
