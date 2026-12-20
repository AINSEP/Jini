import { ToolInputError } from '@jini-ai/core';

export type Input = Readonly<Record<string, unknown>>;

type InputErrorCode = `canvas.${string}`;

export class CanvasInputError extends ToolInputError {
  constructor(readonly code: InputErrorCode, message: string) {
    super({ message: `${message} Details: ${code}` });
  }
}

export function rejectInput(code: InputErrorCode, message: string): never {
  throw new CanvasInputError(code, message);
}

export function diagnosticLabel(value: string): string {
  // Host-provided IDs and unknown keys can contain markup or terminal controls.
  return value.slice(0, 300).replace(/[<>\p{Cc}\p{Cf}]/gu, '�');
}

export function fieldError(path: string, expected: string, prefix: string): never {
  return rejectInput('canvas.input.field', `${prefix} ${diagnosticLabel(path)} must be ${expected}.`);
}

export function invalid(message: string): never {
  throw new ToolInputError({ message });
}

export function record(value: unknown, path = 'input'): Input {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fieldError(path, 'an object', 'Expected a canvas command object.');
  return value as Input;
}

export const DEFAULT_TEXT_MAX_LENGTH = 16_000;

export function string(input: Input, key: string, maxLength = DEFAULT_TEXT_MAX_LENGTH): string {
  const value = input[key];
  if (typeof value !== 'string' || value.length > maxLength) fieldError(key, `text of up to ${maxLength} characters`, `Expected bounded text for ${key}.`);
  return value;
}

export function id(input: Input, key: string): string {
  const value = string(input, key);
  if (!value || value.length > 300 || /[\u0000-\u001f\u007f]/u.test(value)) fieldError(key, 'an identifier of 1–300 characters without control characters', `Expected a stable identifier for ${key}.`);
  return value;
}

export function number(input: Input, key: string, { min, max, integer = false }: {
  min: number; max: number; integer?: boolean;
}): number {
  const value = input[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) fieldError(key, 'a finite number', `Expected a finite number for ${key}.`);
  if (value < min || value > max || (integer && !Number.isSafeInteger(value))) {
    fieldError(key, `${integer ? 'a safe integer' : 'a number'} from ${min} to ${max}`, `Value outside the allowed range for ${key}.`);
  }
  return value;
}

export function choice<const T extends string>(input: Input, key: string, choices: readonly T[]): T {
  const value = string(input, key);
  if (!choices.includes(value as T)) fieldError(key, `one of ${choices.join(', ')}`, `Unsupported option for ${key}.`);
  return value as T;
}

export function revision(input: Input): number {
  return number(input, 'expectedRevision', { min: 0, max: Number.MAX_SAFE_INTEGER - 1, integer: true });
}

export function only(input: Input, keys: readonly string[]): void {
  const unexpected = Object.keys(input).find(key => !keys.includes(key));
  if (unexpected !== undefined) fieldError(unexpected, 'a declared field', 'Unexpected field in the canvas command.');
}
