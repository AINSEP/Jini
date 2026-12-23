import { useEffect, useState } from "react";

import type { AdminPluginProviderSettings } from "../api/plugins-api.types.js";
import type { PluginsPort } from "./plugins-port.hooks.js";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file `PluginProviderSettingsDialog`'s data (2026-10-26): one provider plugin's settings card —
 * its manifest-declared fields, the saved public values, and for each secret only whether one is
 * saved. Secret inputs start empty and stay write-only: an empty secret on save keeps the saved one
 * while the public fields are unchanged (the server's rule); changing one (an endpoint, a host) is
 * refused until the saved secrets are entered again, and the server's message names them.
 *
 * `useX(dependencies)`: the host supplies the port, the translator and its error describer; its own
 * wired hook binds the real ones.
 */

const CONFLICT_MESSAGE = "These settings were changed elsewhere, so nothing was saved. Your entries are kept, and the other fields now show the latest saved values. Check them, then save again.";

const isConflict = (failure: unknown): boolean => (failure as { code?: unknown } | null | undefined)?.code === "PROVIDER_SETTINGS_CONFLICT";

export interface PluginProviderSettingsController {
  card: AdminPluginProviderSettings | null;
  /** The form's current text per field name. */
  values: Readonly<Record<string, string>>;
  setValue: (required: { name: string; value: string }, optional?: Record<string, never>) => void;
  /** Resolves `true` once the server has the values (the dialog then closes with a notice), `false` on a refusal. */
  save: () => Promise<boolean>;
  useSavedKey: () => Promise<boolean>;
  saving: boolean;
  /** A load or save failure, in the screen's words. */
  error: string | null;
  t: Translate;
}

/** Public fields start from their saved value, else the plugin's declared default; secrets always start blank. */
function initialValues(card: AdminPluginProviderSettings): Record<string, string> {
  return Object.fromEntries(card.fields.map((field) => [field.name, field.secret ? "" : field.value ?? field.default ?? ""]));
}

export function usePluginProviderSettings(
  { pluginId, port, t, describeApiError }: {
    pluginId: string;
    port: Pick<PluginsPort, "getProviderSettings" | "saveProviderSettings" | "useProjectKey">;
    t: Translate;
    /** The host's error describer (it knows the host's error type and server codes). */
    describeApiError: (required: { e: unknown; fallback: string }) => string;
  },
  _optional = {},
): PluginProviderSettingsController {
  const [card, setCard] = useState<AdminPluginProviderSettings | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    port.getProviderSettings({ id: pluginId }).then(
      (loaded) => { if (live) { setCard(loaded); setValues(initialValues(loaded)); } },
      (failure: unknown) => { if (live) setError(describeApiError({ e: failure, fallback: t("failed to load plugin settings") })); },
    );
    return () => { live = false; };
  }, [pluginId, port, t, describeApiError]);
  const applyAndReport = async ({ apply, recover }: {
    apply: () => Promise<{ card: AdminPluginProviderSettings; fields: AdminPluginProviderSettings }>;
    recover?: (required: { failure: unknown }) => Promise<void>;
  }) => {
    setSaving(true);
    setError(null);
    try {
      const result = await apply();
      setCard(result.card);
      setValues(initialValues(result.fields));
      if (result.card.appliesAt === "failed") {
        setError(result.card.message ?? t("Saved, but the provider could not start. Check the plugin settings and save again."));
        return false;
      }
      return true;
    } catch (failure) {
      setError(describeApiError({ e: failure, fallback: t("failed to save plugin settings") }));
      await recover?.({ failure });
      return false;
    } finally {
      setSaving(false);
    }
  };
  /** After a refused stale save: show what is saved now around the user's own entries, so they can compare
   *  and save again. If the read fails, the form and the server's message stay as they are. */
  const showLatest = async ({ failure, entered }: { failure: unknown; entered: Record<string, string> }) => {
    if (!isConflict(failure)) return;
    const latest = await port.getProviderSettings({ id: pluginId }).catch(() => null);
    if (!latest) return;
    setCard(latest);
    setValues({ ...initialValues(latest), ...entered });
    setError(t(CONFLICT_MESSAGE));
  };
  const save = () => {
    const baseline = card ? initialValues(card) : {};
    // The server merges submitted settings. Resending untouched values would overwrite newer edits.
    const changed = Object.fromEntries(Object.entries(values).filter(([name, value]) => value !== baseline[name]));
    // The card's revision makes the server refuse this save if the public values changed since it was read.
    const revision = card?.revision === undefined ? {} : { revision: card.revision };
    return applyAndReport({ recover: ({ failure }) => showLatest({ failure, entered: changed }), apply: async () => {
      const next = await port.saveProviderSettings({ id: pluginId, values: changed, ...revision });
      return { card: next, fields: next };
    } });
  };
  const useSavedKey = async () => {
    if (!card?.keyId || !port.useProjectKey) return false;
    const keyId = card.keyId;
    const useProjectKey = port.useProjectKey.bind(port);
    return applyAndReport({ apply: async () => {
      const usage = await useProjectKey({ keyId, use: true });
      const next = await port.getProviderSettings({ id: pluginId });
      // Usage updates display status; inputs must come from the raw reread, with secrets blank.
      return { card: { ...next, ...usage }, fields: next };
    } });
  };
  return { card, values, setValue: ({ name, value }, _optional = {}) => setValues((current) => ({ ...current, [name]: value })), save, useSavedKey, saving, error, t };
}
