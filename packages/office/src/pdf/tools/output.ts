export type Inverse = () => void | Promise<void>;
import { z } from 'zod';

export function jsonResult(value: unknown): z.output<ReturnType<typeof z.json>> {
  return JSON.parse(JSON.stringify(value ?? null));
}

// JSON commands have always normalized undefined fields, toJSON values and empty replies.
export const jsonOutput = z.preprocess(jsonResult, z.json());

// An inverse belongs to the original domain result, before JSON normalization copies it.
const recordedInverses = new WeakMap<object, Inverse>();

export function withCommandUndo<T extends object>(output: T, inverse: Inverse) {
  recordedInverses.set(output, inverse);
  return output;
}

export const recordedInverse = () => (_: unknown, raw: unknown) =>
  raw && typeof raw === 'object' ? recordedInverses.get(raw) : undefined;
