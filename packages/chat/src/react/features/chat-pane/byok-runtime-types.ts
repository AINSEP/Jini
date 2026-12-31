/**
 * What the host's BYOK credential actually resolves to, for the picker to report while
 * `executionMode` is `'api'`.
 *
 * Exists because the picker had no way to describe the API path at all. It knew only that the mode
 * was selectable (`apiModeAvailable`), so every label it rendered came from the detected CLI
 * inventory — a popover reading "Claude Code · Default model", offering a CLI agent list, a
 * "Default (CLI config)" model select and a Rescan PATH button, while the pane was in fact talking
 * to Gemini over an API key. None of those controls affect an API turn.
 *
 * Optional, and the picker degrades honestly without it — unnamed provider, no model line — rather
 * than falling back to CLI labels, which would restate the same wrong claim.
 */
export interface ByokRuntimeSummary {
  /** Human-readable provider name, e.g. `'Google Gemini'`. Usually a `ProviderPreset.title`. */
  providerLabel?: string;
  /**
   * A provider key is saved. Only matters while API mode is unavailable: a host with no API chat mode
   * sets it so the API row reads "Key saved" instead of asking for a key it already has.
   */
  keySaved?: boolean;
  /** The configured model id, e.g. `'gemini-2.5-flash-lite'`. */
  model?: string;
  /**
   * Brand-mark id for `AgentIcon`, e.g. `'gemini'`.
   *
   * Host-supplied rather than derived here from `providerLabel`, because which brand assets exist
   * is a fact about the HOST's asset directory (`agentIconBasePath`), not about the provider. A
   * package-side guess would render a broken image for any host that ships a different set.
   * Omitted means "no mark available", and the picker falls back to a generic API glyph rather
   * than to the selected CLI's logo, which would name the wrong runtime.
   */
  iconId?: string;
  /**
   * Models this credential can run — the same discovered list the host's own BYOK settings show.
   *
   * Supplying it (together with `onByokModelChange`) turns the model row into a real picker
   * writing back to the host's stored config, so the composer and the settings screen are two
   * views of one value. Omit for a read-only display.
   */
  models?: readonly { id: string; label: string }[];
  /** Reasoning choices for the active API model. The host owns persistence and request mapping. */
  reasoning?: { value?: string; options: readonly { id: string; label: string }[] };
}
