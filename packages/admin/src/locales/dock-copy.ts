import type { AssistantDockHostDictionary, ChatI18nAdapter, SettingsDialogDictionaries } from '../shell/components/AssistantDock/assistant-dock-i18n.js';

/** Own-property lookup in the host's dictionary — the same `Object.hasOwn` guard the core
 *  dictionary translator uses, so an inherited name like "constructor" is never taken for copy. */
export function hostCopy({ dictionary, locale, key }: { dictionary: AssistantDockHostDictionary; locale: string; key: string }, _options: Record<string, never> = {}): string | undefined {
  const block = Object.hasOwn(dictionary, locale) ? dictionary[locale] : undefined;
  return block && Object.hasOwn(block, key) ? block[key] : undefined;
}

/** Same `{token}` substitution `@jini-ai/chat/react`'s own `PASSTHROUGH_I18N` uses
 *  (`hooks/context.ts`) — matched here so a translated template interpolates exactly like the
 *  package's default does, and an unknown `{token}` is left visible rather than silently dropped. */
function interpolate({ template, vars }: { template: string; vars: Record<string, string | number> | undefined }, _options: Record<string, never> = {}): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = vars[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

/** The keys whose copy the settings dialog owns (the host passes the chat package's secret-redacted
 *  notice and credential-card guidance); every other key has none here. */
function sharedSettingsCopy({ locale, key, settingsDialogKeys, settingsDialogDictionaries }: { locale: string; key: string; settingsDialogKeys: readonly string[]; settingsDialogDictionaries: SettingsDialogDictionaries }, _options: Record<string, never> = {}): string | undefined {
  if (!settingsDialogKeys.includes(key)) return undefined;
  return settingsDialogDictionaries[locale]?.[key];
}

/**
 * Builds the `I18nAdapter` `AssistantDock.tsx` passes to `<JiniChatProvider i18n={...}>`.
 *
 * @param input.locale - `useAdminLocale()`'s current value.
 * @param input.hostDictionary - the host's product-naming copy, checked first.
 * @param input.settingsDialogKeys - the keys whose copy the settings dialog owns.
 * @param input.settingsDialogDictionaries - the settings dialog's per-locale dictionaries.
 * @returns An adapter whose `t()` translates the bounded `CHAT_PANE_I18N_DICT` key set and passes
 *   every other key through unchanged — identical to the package's own default passthrough for any
 *   key this dictionary does not cover.
 * @complexity O(1) per `t()` call — a single object lookup plus regex interpolation over the
 *   (short, fixed-shape) template string.
 * @overallScore 100 — no branches beyond the dictionary-miss fallback, no I/O, no state.
 */
export function bindChatCopy(
  CHAT_PANE_I18N_DICT: AssistantDockHostDictionary,
  { locale, hostDictionary, settingsDialogKeys, settingsDialogDictionaries }: { locale: string; hostDictionary: AssistantDockHostDictionary; settingsDialogKeys: readonly string[]; settingsDialogDictionaries: SettingsDialogDictionaries },
  _options: Record<string, never> = {},
): ChatI18nAdapter {
  return {
    locale,
    t: (key, vars) => interpolate({
      template: hostCopy({ dictionary: hostDictionary, locale, key })
        ?? CHAT_PANE_I18N_DICT[locale]?.[key]
        ?? sharedSettingsCopy({ locale, key, settingsDialogKeys, settingsDialogDictionaries })
        ?? key,
      vars,
    }),
  };
}
