import type { ToolContributor } from "@jini-ai/core";
import { buildSiteInspectionRegistrations, siteInspectionDerivedRisk } from "./tool-registrations.js";

type InspectionDeps = Parameters<typeof buildSiteInspectionRegistrations>[0];
type LiveDeps = NonNullable<Parameters<typeof buildSiteInspectionRegistrations>[1]>;

/** Bind inspection to the host's route projection and guarded live client.
 * `live` carries the host's publish-peer rule, so inspection never imports another feature.
 * Omitted (tests, older compositions): `fetch_live_url` has no live deps.
 * @complexity O(1); origins are resolved by the live port when a tool runs.
 */
export function bindSiteInspectionTools<TDeps extends object, TLive extends object>(required: {
  resolveDeps(required: { routeDeps: TDeps }): InspectionDeps;
  resolveLiveDeps(required: { routeDeps: TDeps; live: TLive }): LiveDeps;
}, _optional: Record<string, never> = {}) {
  function build(routeDeps: TDeps, liveDeps?: LiveDeps) {
    return buildSiteInspectionRegistrations(required.resolveDeps({ routeDeps }), liveDeps);
  }

  function contribute(live?: TLive, _options: Record<string, never> = {}): ToolContributor<TDeps, unknown> {
    return {
      domain: "site-inspection", risk: siteInspectionDerivedRisk,
      build: routeDeps => build(routeDeps, live === undefined ? undefined : required.resolveLiveDeps({ routeDeps, live })),
    };
  }

  return { buildSiteInspectionRegistrations: build, contributeSiteInspectionTools: contribute };
}
