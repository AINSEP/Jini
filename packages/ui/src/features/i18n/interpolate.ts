import type { TranslationVars } from './types.js';

/** Preserve placeholders with no supplied value in UI copy. */
export function interpolate({ template, vars }: { template: string; vars: TranslationVars | undefined }, _options = {}): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value == null ? match : String(value);
  });
}

export const translateKey = (key: string, vars?: TranslationVars): string => interpolate({ template: key, vars });
