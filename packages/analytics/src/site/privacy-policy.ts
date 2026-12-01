import type { AnalyticsPrivacyPolicy } from "../types.js";

/**
 * Preserve bounded event bags (ADR-022 bounded-cost discipline: 20 keys and 200-char strings)
 * and 30-minute same-day sessions (ADR-035). A visit crossing a time-window edge gets two IDs;
 * true cross-window stitching is a later rollup/session-table concern.
 */
export const analyticsPrivacyPolicy: AnalyticsPrivacyPolicy = {
  maxEventPropCount: 20,
  maxEventPropStringLength: 200,
  sessionWindowMinutes: 30,
};

