export interface PhoneDevice {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  kind: 'simulator' | 'emulator' | 'device';
  state: string;
  supported: boolean;
  reason?: string;
}

export interface Point { x: number; y: number }
export interface PhoneElement {
  label: string;
  role: string;
  bounds: Point & { width: number; height: number };
}

export type PhoneAction =
  | { kind: 'open_url'; url: string }
  | { kind: 'tap'; target: Point | string }
  | { kind: 'type'; text: string }
  | { kind: 'swipe'; from: Point; to: Point; durationMs: number }
  | { kind: 'logs'; lines: number; sinceMs?: number }
  | { kind: 'read' }
  | { kind: 'screenshot' };

export type PhoneResult = void | Uint8Array | PhoneElement[] | string[];

export interface PhoneBackend {
  list(): Promise<PhoneDevice[]>;
  /** Resolve only after an exclusive, successful boot. Never adopt an existing session. */
  boot(device: PhoneDevice): Promise<void>;
  shutdown(device: PhoneDevice): Promise<void>;
  shutdownSync(device: PhoneDevice): void;
  execute(device: PhoneDevice, action: PhoneAction): Promise<PhoneResult>;
}

export const iphoneReason = 'Real iPhones need WebDriverAgent signing, which the agent door does not support. Use the iOS simulator or an Android device.';

export class PhoneError extends Error {
  constructor(readonly code: 'missing_binary' | 'timeout' | 'command_failed' | 'unsupported' |
    'unavailable' | 'expo_missing' | 'invalid_input' | 'label_missing', message: string) {
    super(message);
    this.name = 'PhoneError';
  }
}
