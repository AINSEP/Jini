import { isAccent, type AppearanceSettings } from './appearance.js';
import { asRecord } from './manifest.js';

export function parseAccent(value: unknown): AppearanceSettings['accent'] {
  if (isAccent(value)) return value.toLowerCase();
  const { light, dark } = asRecord(value) ?? {};
  if (!isAccent(light) || !isAccent(dark)) return null;
  return { light: light.toLowerCase(), dark: dark.toLowerCase() };
}
