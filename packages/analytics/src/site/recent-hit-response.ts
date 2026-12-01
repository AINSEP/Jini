import type { DeviceClass, HitKind, NormalizedHit } from "@jini-ai/core/contracts/site/analytics";

/** The bounded, honest subset of a `NormalizedHit` this screen shows — raw ingest fields only. */
export interface AdminAnalyticsHitResponse {
  occurredAt: string;
  kind: HitKind;
  path: string;
  referrerHost: string | null;
  deviceClass: DeviceClass;
  browserFamily: string | null;
  eventName: string | null;
}

export function toAdminAnalyticsHitResponse({ hit }: { hit: NormalizedHit }, _optional = {}): AdminAnalyticsHitResponse {
  return {
    occurredAt: hit.occurredAt,
    kind: hit.kind,
    path: hit.path,
    referrerHost: hit.referrerHost,
    deviceClass: hit.deviceClass,
    browserFamily: hit.browserFamily,
    eventName: hit.eventName,
  };
}

