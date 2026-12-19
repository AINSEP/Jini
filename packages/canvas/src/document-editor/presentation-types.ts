export type EditorTranslate = (key: string, vars?: Record<string, string | number>) => string;

export const english: EditorTranslate = (key, vars) =>
  key.replace(/\{(\w+)\}/gu, (match, name: string) => String(vars?.[name] ?? match));
