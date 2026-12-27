import { SETTINGS_DIALOG_DICTIONARIES } from "@jini-ai/core/settings";
import { navigate } from "../../shell/lib/router.js";
import { bindSettingsUiTranslators, type SettingsUiTranslatorSources } from "./settings-ui-translators.js";

/** Eager translator for hosts using the synchronous dictionary API. */
export function createSettingsUiTranslators(sources: SettingsUiTranslatorSources, _options = {}) {
  return bindSettingsUiTranslators({ ...sources, chromeDictionary: SETTINGS_DIALOG_DICTIONARIES[sources.settingsLocale] });
}

export function createSettingsTabChange(_required: Record<string, never>, _options = {}) {
  /**
   * Keeps `?tab=` in sync as the operator switches tabs, so the URL is always a correct deep link
   * back to whatever is on screen — not just the one the panel happened to open on. `replace`, not a
   * new history entry per click: switching tabs is not a navigation Back should step through one at
   * a time, the same reasoning `navigate()`'s own legacy-hash-redirect caller applies.
   *
   * Fires even before any `?tab=` is present (`requestedTabId` is `undefined` then, so the shell
   * manages the active tab itself) — `useTabbedDialog`'s `setActiveTabId` calls
   * `onActiveTabIdChange` unconditionally, controlled or not. That is what turns the very first tab
   * click into the point the URL starts tracking the panel, with no local "which tab" state needed
   * here to make that happen.
   */
  return (nextTabId: string) => {
    navigate({ routePath: `/settings?tab=${nextTabId}` }, { replace: true });
  };

}
