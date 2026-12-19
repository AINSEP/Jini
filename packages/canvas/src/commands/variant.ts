import type { CanvasComponent, CanvasComponentVariant, CanvasVariantKey } from '../contracts.js';
import { diagnosticLabel, fieldError, id, record, rejectInput } from './input.js';

export function readVariantKey(value: unknown): CanvasVariantKey {
  const key = record(value, 'key');
  const axes = Object.keys(key).sort();
  if (axes.length < 1 || axes.length > 4) fieldError('key', 'a map of 1–4 variant axes to choices', 'Choose an exact variant.');
  // fromEntries keeps a literal __proto__ axis as data. Sorted axes make stored keys deterministic.
  return Object.fromEntries(axes.map(axis => {
    id({ 'key axis': axis }, 'key axis');
    return [axis, id({ [`key.${axis}`]: key[axis] }, `key.${axis}`)];
  }));
}

export function sameAxes(left: CanvasVariantKey, right: CanvasVariantKey): boolean {
  const axes = Object.keys(left);
  return axes.length === Object.keys(right).length && axes.every(axis => Object.hasOwn(right, axis));
}

export function sameVariant(left: CanvasVariantKey | undefined, right: CanvasVariantKey | undefined): boolean {
  // Two absent selections both use the base. Otherwise match the entire key.
  if (!left || !right) return left === right;
  return sameAxes(left, right) && Object.keys(left).every(axis => left[axis] === right[axis]);
}

export function variantError(key: CanvasVariantKey, hint = ''): never {
  const label = diagnosticLabel(JSON.stringify(key));
  rejectInput('canvas.component.variant', `Variant ${label} must match exactly one available row.${hint ? ` ${hint}` : ''}`);
}

export function variantRow(definition: CanvasComponent, key: CanvasVariantKey): CanvasComponentVariant {
  const matches = definition.variants?.filter(row => sameVariant(row.key, key));
  // Persisted content may be loaded by a host. Never guess when a row is missing or ambiguous.
  if (matches?.length !== 1) variantError(key);
  return matches[0]!;
}
