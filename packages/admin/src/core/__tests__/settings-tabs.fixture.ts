import { vi } from "vitest";
import { createSettingsTabs, DEFAULT_INSTRUCTIONS } from "../settings-tabs.js";
import type { AppearanceConfig, InterfaceConfig } from "../settings-tabs.js";

export const DEFAULT_NOTIFICATIONS = { soundEnabled: false, successSoundId: "ding", failureSoundId: "buzz", desktopEnabled: false };
// Example host policy injected into the codecs, never production defaults in Jini.
export const DEFAULT_APPEARANCE: AppearanceConfig = { theme: "light", accentColor: "#2563eb" };
export const DEFAULT_INTERFACE: InterfaceConfig = { hideChatFabWhileOpen: true, wrapTabs: false, adminTheme: "classic" };
export const DEFAULT_LOCALE = "en";
export const INTERFACE_NAMESPACE = "core.interface";
type Deps = Parameters<typeof createSettingsTabs>[0]["deps"];
export type NotificationsPreferences = Deps["DEFAULT_NOTIFICATIONS"];
export type PrivacyConsentState = Parameters<ReturnType<typeof createSettingsTabs>["savePrivacy"]>[0];

/** Mock only the injected I/O boundary; typed ledger readers remain real. */
export function createSettingsTabsFixture({ callbacks = {} }: {
  callbacks?: Partial<Pick<Deps, "onMetricsWithdrawal" | "onMetricsSaved">>;
}, _optional = {}) {
  const loadNamespaceValues = vi.fn<Deps["loadNamespaceValues"]>(async () => new Map<string, unknown>());
  const saveChangedEntries = vi.fn<Deps["saveChangedEntries"]>(async () => []);
  const tabs = createSettingsTabs({ deps: {
    loadNamespaceValues, saveChangedEntries, interfaceNamespace: INTERFACE_NAMESPACE, legacyThemeId: "classic",
    DEFAULT_INSTRUCTIONS, DEFAULT_LOCALE, DEFAULT_NOTIFICATIONS, DEFAULT_APPEARANCE, DEFAULT_INTERFACE,
    normalizeAccentColor: ({ value }) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : null,
    onMetricsWithdrawal: () => undefined, onMetricsSaved: () => undefined, ...callbacks,
  } });
  return { loadNamespaceValues, saveChangedEntries, ...tabs };
}
