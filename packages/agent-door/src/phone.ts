export * from './phone/port.js';
export { createPhoneBackend } from './phone/backend.js';
export { createPhoneSession } from './phone/session.js';
export type { CommandOptions } from './phone/exec.js';

import type { CommandOptions } from './phone/exec.js';
import type { PhoneBackend } from './phone/port.js';

export interface PhoneOptions extends CommandOptions {
  backend?: PhoneBackend;
  idleMs?: number;
}
