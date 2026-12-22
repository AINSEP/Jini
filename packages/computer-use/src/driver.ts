import type {
  ComputerDirection, ComputerImage, ComputerKey, ComputerLoginInput, ComputerLoginView, ComputerProviderApp,
  ComputerSnapshot, ComputerTarget, ComputerUseCapabilities, ComputerWindow, LoginTarget,
} from './contracts.js';

export type ComputerElementTarget = { kind: 'element'; id: string };
/** A point is only meaningful in a named, recent frame. No tool in this version acts on points. */
export type ComputerPointTarget = { kind: 'point'; x: number; y: number; frame: string };
export type ComputerActionTarget = ComputerElementTarget | ComputerPointTarget;

export type ComputerAction =
  | { kind: 'click' | 'double_click'; target: ComputerActionTarget }
  | { kind: 'type'; target: ComputerActionTarget; text: string }
  | { kind: 'key'; target: ComputerActionTarget; key: ComputerKey }
  | { kind: 'scroll'; target: ComputerActionTarget; direction: ComputerDirection; amount: number }
  | { kind: 'drag'; target: ComputerPointTarget; to: ComputerPointTarget };

/** Trusted adapters must bind input and captures to the supplied app and window, or refuse. */
export interface ComputerUseDriver {
  readonly capabilities: ComputerUseCapabilities;
  listApps(signal: AbortSignal): Promise<ComputerProviderApp[]>;
  listWindows(app: string, signal: AbortSignal): Promise<ComputerWindow[]>;
  screenshot(window: ComputerTarget, maxDimension: number, signal: AbortSignal): Promise<ComputerImage>;
  snapshot(window: ComputerTarget, signal: AbortSignal): Promise<ComputerSnapshot>;
  focusApp(window: ComputerTarget, signal: AbortSignal): Promise<void>;
  act(window: ComputerTarget, action: ComputerAction, signal: AbortSignal): Promise<void>;
  readClipboard(signal: AbortSignal): Promise<string>;
  loginView?(window: ComputerTarget, identity: string, signal: AbortSignal): Promise<ComputerLoginView | undefined>;
  loginTarget?(input: ComputerLoginInput, signal: AbortSignal): Promise<LoginTarget | undefined>;
  close(): void;
}
