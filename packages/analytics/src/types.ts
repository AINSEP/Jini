import type { UUID } from "@jini-ai/core/primitives";
export type { HitKind, DeviceClass, UtmParams, IngestBeacon, IngestContext, NormalizedHit } from "@jini-ai/core/contracts/site/analytics";

/** Required collection bounds; no host privacy policy is chosen implicitly. */
export interface AnalyticsPrivacyPolicy {
  maxEventPropCount: number;
  maxEventPropStringLength: number;
  sessionWindowMinutes: number;
}

/**
 * Which sink adapter a site routes ingest through (rule-of-two — see ports.ts).
 * Which sink a site routes through: `"local"` = the host's built-in sink only (default); any other
 * value is the id of a registered vendor forwarder that receives hits IN ADDITION to the built-in
 * sink (see forwarding.ts). Widened from `"local" | "forwarding"`; `"forwarding"` was never produced.
 */
export type AnalyticsSinkKind = "local" | (string & {});

/** Per-site analytics configuration. `enabled=false` is the hard disable switch (Tier-3 replaceability). */
export interface AnalyticsSiteConfig {
  workspaceId: UUID;
  enabled: boolean;
  honorDoNotTrack: boolean;
  honorGlobalPrivacyControl: boolean;
  /** TTL for the raw buffer + session tables in days (durable aggregates are unaffected). */
  rawRetentionDays: number;
  /** Path globs excluded from collection (e.g. admin/preview). */
  excludedPaths: readonly string[];
  /** IP ranges excluded (matched transiently at ingest; never stored on a row). */
  excludedIpRanges: readonly string[];
  /** Which sink adapter to route through. */
  sink: AnalyticsSinkKind;
}
