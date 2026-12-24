/**
 * @file `toAdminPluginResponse()` — DTO mapping for the admin plugin list / set-enabled wire shape
 *
 * Purpose:
 * Projects a `PluginDiscoveryRecord` plus its (possibly absent) `PluginActivationRecord` into the
 * exact `api.spec.md` §5 wire shape — `enabled` is the one field discovery itself does not know
 * (state.spec.md §2: "enabled: boolean # projected from plugin_activations"); this function is
 * where that projection happens (discovery.ts stays activation-ignorant by design).
 *
 * Architectural role:
 * TDD-certified implementation (implementation outline C-017). `toAdminPluginResponse()` is a pure
 * projection — no I/O — that folds discovery's `tier`/`status`/`errors` with activation's
 * `enabled`/quarantine fields into the wire envelope. Routes, authorization and transport stay
 * with the host.
 */
import type { AdminPluginDto } from '@jini-ai/core/contracts/site/cms-plugins';
import type { PluginActivationRecord } from "./activation.js";
import type { PluginDiscoveryRecord } from "./discovery-types.js";
import type { PluginConflict } from "./plugin-claims.js";

/**
 * api.spec.md §5 per-plugin admin wire shape.
 *
 * @agent-note Key order is the serialized wire order; a host must send this object as returned
 * (no re-keying) so saved/compared bytes stay identical.
 */
export type AdminPluginEnvelope = AdminPluginDto;

/**
 * Required inputs of {@link toAdminPluginResponse}.
 *
 * @agent-note Both records belong to the same plugin id; the host reads them (one discovery pass,
 * one activation read) and this function never re-reads either.
 */
export interface ToAdminPluginResponseRequired {
  /** One plugin's discovery-time record (source/status/errors). */
  readonly discovery: PluginDiscoveryRecord;
  /** That plugin's persisted activation row, or `null` when it has never been enabled (treated as
   * disabled — `enabled: false`, not an error). */
  readonly activation: PluginActivationRecord | null;
}

/** Optional inputs of {@link toAdminPluginResponse}. */
export interface ToAdminPluginResponseOptional {
  /** This plugin's entry from `listPluginConflicts()`, if any. */
  readonly conflicts?: readonly PluginConflict[];
  readonly startFailure?: NonNullable<AdminPluginDto["startFailure"]>;
}

/**
 * Projects one discovery record + its (possibly absent, meaning "never enabled") activation
 * record into the wire shape. Pure — no I/O.
 *
 * @agent-note Pure and synchronous: no I/O, no shared state, safe per call from any host route or
 * agent tool. Never throws for a well-typed input. The host owns the route, authorization and
 * transport; this function only shapes the envelope.
 */
export function toAdminPluginResponse(
  required: ToAdminPluginResponseRequired,
  optional: ToAdminPluginResponseOptional = {}
): AdminPluginEnvelope {
  const { discovery, activation } = required;
  return {
    id: discovery.id,
    name: discovery.name,
    version: discovery.version,
    source: discovery.source,
    tier: (discovery.tier ?? "tier-3") as AdminPluginEnvelope["tier"],
    status: discovery.status,
    enabled: activation?.enabled ?? false,
    quarantine: quarantineResponse({ activation }),
    errors: discovery.errors,
    conflicts: optional.conflicts ?? [],
    ...(activation?.enabled && optional.startFailure ? { startFailure: optional.startFailure } : {}),
    ...providerSettingsFlag({ discovery }),
  };
}

function providerSettingsFlag({ discovery }: { discovery: PluginDiscoveryRecord }): Pick<AdminPluginDto, "providerSettings"> {
  const hasSettings = discovery.manifest?.contributes?.providers?.some((provider) => (provider.settings?.length ?? 0) > 0);
  return hasSettings ? { providerSettings: true } : {};
}

/** Partial activation metadata is not a quarantine in the admin wire contract. */
function quarantineResponse({ activation }: { activation: PluginActivationRecord | null }, _options = {}): AdminPluginEnvelope["quarantine"] {
  if (activation?.quarantinedAt !== undefined && activation.quarantineReason !== undefined && activation.quarantineFailureCount !== undefined) {
    return { at: activation.quarantinedAt, reason: activation.quarantineReason, consecutiveFailures: activation.quarantineFailureCount };
  }
  return null;
}
