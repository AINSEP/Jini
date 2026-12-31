/** Per-locale copy the host owns because it names the product. Checked before this file's own
 *  dictionaries, so a product string never has to ship inside the reusable package. */
export type AssistantDockHostDictionary = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Structural slice of the chat package's settings-dialog dictionaries (locale → key → copy). */
export type SettingsDialogDictionaries = Readonly<Partial<Record<string, Readonly<Record<string, string>>>>>;

/** Structural slice of the chat package's `I18nAdapter` contract (`JiniChatProvider`'s `i18n` prop). */
export interface ChatI18nAdapter { t: (key: string, vars?: Record<string, string | number>) => string; locale: string }
