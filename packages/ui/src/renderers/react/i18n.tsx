/** Default labels preserve placeholders when no substitution is supplied. */
type TranslationVars = Record<string, string | number>;
function interpolate({ template, vars }: { template: string; vars: TranslationVars | undefined }): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = vars[name];
    return value == null ? `{${name}}` : String(value);
  });
}

// Keep the previous fallback translator identity stable across renders.
const translate = (key: string, vars?: TranslationVars): string => interpolate({ template: key, vars });

/** Hosts can supply a translation hook through PreviewModalShell props. */
export function useT() {
  return translate;
}
