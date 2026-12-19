type TranslationVars = Record<string, string | number>;

/** Preserve placeholders with no supplied value in translated copy. */
export function interpolateTranslation({ template, vars }: { template: string; vars: TranslationVars | undefined }, _options = {}): string {
  // Without values, preserve every placeholder verbatim.
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value == null ? match : String(value);
  });
}

export const translateKey = (key: string, vars?: TranslationVars): string => interpolateTranslation({ template: key, vars });
