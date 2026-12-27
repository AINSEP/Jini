import { validateComputerImage } from './audit.js';
import type { ComputerTarget } from './contracts.js';
import { requiresComputerHandoff } from './policy.js';
import { inspect, remember, type CallState } from './session-state.js';
import { computerTools } from './tools.js';
import { waitForLabel } from './wait.js';

export type WindowRead = 'snapshot' | 'screenshot' | 'focus_app' | 'read_clipboard' | 'wait_for';

async function waitThenRemember(state: CallState, args: unknown, target: ComputerTarget) {
  const { session, signal, capture, handoff } = state;
  const { label, timeoutMs } = computerTools.wait_for.input.parse(args);
  const result = await waitForLabel({ driver: session.driver, target, label, timeoutMs, signal, waitThroughProtectedScreens: state.waitThroughProtectedScreens });
  signal.throwIfAborted();
  if (requiresComputerHandoff(result)) return handoff('A protected screen was detected.');
  await capture(target);
  return remember(session, target, result);
}

export async function runWindowRead(state: CallState, operation: WindowRead, raw: unknown, target: ComputerTarget) {
  const { session, signal, capture, handoff } = state;
  const { driver } = session;
  const args = computerTools[operation].input.parse(raw);
  const snapshot = await inspect(state, target);
  if (operation === 'snapshot') {
    await capture(target);
    return remember(session, target, snapshot);
  }
  if (operation === 'wait_for') return waitThenRemember(state, args, target);
  if (!snapshot.complete) return handoff('The accessibility snapshot is incomplete. Continue in the app manually.');
  if (operation === 'read_clipboard') {
    if (!await state.approveClipboard(signal)) throw new Error('Clipboard access was declined.');
    await inspect(state, target);
  }
  await capture(target);
  signal.throwIfAborted();
  if (operation === 'focus_app') {
    state.dispatched();
    await driver.focusApp(target, signal);
    return { status: 'focused' };
  }
  if (operation === 'read_clipboard') return { text: await driver.readClipboard(signal) };
  const image = validateComputerImage(await driver.screenshot(target, 700, signal), 1_200_000);
  return { content: [{ type: 'image', ...image }] };
}

/** A recognised sign-in page is reported before the protected-screen check, which would otherwise hand it off. */
export async function observeWindow(state: CallState, raw: unknown, target: ComputerTarget) {
  const { session, signal } = state;
  const login = await session.driver.loginView?.(target, session.apps.get(target.app)!.identity, signal);
  return login ?? runWindowRead(state, 'snapshot', raw, target);
}
