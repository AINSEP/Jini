import { ToolInputError } from '@jini-ai/core';

export type Input = Readonly<Record<string, unknown>>;

export function invalid(message: string): never {
  throw new ToolInputError({ message });
}

export function record(value: unknown): Input {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a canvas command object.');
  return value as Input;
}

export function string(input: Input, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.length > 16_000) invalid(`Expected bounded text for ${key}.`);
  return value;
}

export function id(input: Input, key: string): string {
  const value = string(input, key);
  if (!value || value.length > 300 || /[\u0000-\u001f\u007f]/u.test(value)) invalid(`Expected a stable identifier for ${key}.`);
  return value;
}

export function number(input: Input, key: string, { min, max, integer = false }: {
  min: number; max: number; integer?: boolean;
}): number {
  const value = input[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`Expected a finite number for ${key}.`);
  if (value < min || value > max || (integer && !Number.isSafeInteger(value))) invalid(`Value outside the allowed range for ${key}.`);
  return value;
}

export function choice<const T extends string>(input: Input, key: string, choices: readonly T[]): T {
  const value = string(input, key);
  if (!choices.includes(value as T)) invalid(`Unsupported option for ${key}.`);
  return value as T;
}

export function revision(input: Input): number {
  return number(input, 'expectedRevision', { min: 0, max: Number.MAX_SAFE_INTEGER - 1, integer: true });
}

export function only(input: Input, keys: readonly string[]): void {
  if (Object.keys(input).some(key => !keys.includes(key))) invalid('Unexpected field in the canvas command.');
}
