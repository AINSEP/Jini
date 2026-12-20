/** Locale to exact source display string to translation or source hash. */
export type CatalogLocaleStrings = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Metadata projected from one published plugin. */
export interface CatalogEntry {
  kind: 'provider' | 'agent';
  id: string;
  publisherIdentity: string;
  packageName: string;
  version: string;
  pluginVersion: string;
  path: string;
  contract: { id: string; version: string | number };
  description: string;
  expectedDigests: Record<string, string> | null;
  readonly i18n?: CatalogLocaleStrings;
  readonly i18nSources?: CatalogLocaleStrings;
}

declare const catalog: CatalogEntry[];
export default catalog;
