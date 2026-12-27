import { ToolInputError } from '@jini-ai/core';
import type { AppearanceRefusalCode, ImportedTheme } from '../appearance.js';
import type { StoreContext } from './storage.js';

export function refuse(message: string, code: AppearanceRefusalCode = 'package-invalid'): never {
  throw Object.assign(new ToolInputError({ message }), { code });
}

export function themeExists(id: unknown, imported: ImportedTheme[], { themes, defaults }: StoreContext): id is string {
  return id === defaults.theme || themes.some(theme => theme.id === id) || imported.some(theme => theme.id === id);
}
