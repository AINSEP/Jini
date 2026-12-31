import { isAccent, type AppearanceSettings } from './appearance.js';
import { asRecord } from './manifest.js';

export function parseAccent(value: unknown): AppearanceSettings['accent'] | NonNullable<AppearanceSettings['schemeAccents']> {
  if (isAccent(value)) return value.toLowerCase();
  const { light, dark } = asRecord(value) ?? {};
  if (!isAccent(light) || !isAccent(dark)) return null;
  return { light: light.toLowerCase(), dark: dark.toLowerCase() };
}

export function accentFields(value: ReturnType<typeof parseAccent>) {
  if (typeof value === 'string' || value === null) return { accent: value, schemeAccents: null };
  return { accent: null, schemeAccents: value };
}
