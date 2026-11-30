# Generic plugin boundary inventory — J08, 2026-11-30

This is a source inventory of the relevant Jini packages, with one completed SDK declaration
validation slice. It does not certify running marketplace, browser or worker journeys. Jini package
versions stay 0.x; the site manifest's `engine: 1` and the Agent Plugin host contract's `1.0.0`
describe independent contracts.

Round 2 also completes the **site/provider Plugins screen** management list
([screen](../../admin/src/screens/plugins/Plugins.tsx),
[actions](../../admin/src/screens/plugins/InstalledPluginAction.tsx)): Installed contains every
on/off package; every row has a switch, with host-refused activation disabled. Built-ins have a
translated Built in label and no removal control. Site packages expose the existing confirmed
Trash action alongside activation, retaining the enabled-package refusal. Downloaded is absent
from navigation and old deep links fall back to Installed. The existing host hooks, authorization,
install preview and Trash port remain the lifecycle owners. Round 3 completes the generic Agent Plugins module
management contract described below; the separate site-facing Agent Plugins screen still needs
its single-list/uninstall work. Tests are authored, not locally executed.

| Boundary | Existing implementation | Remaining work |
| --- | --- | --- |
| Manifest families and kinds | Agent Plugins use `plugin.json`, optional `mcp.json` and namespace extensions ([manifest](../../agent-plugins/src/manifest.ts)). Site/provider artifacts use `jini.plugin.json`, trust tiers, capability/hook declarations and `contributes` ([types](../src/host/manifest-types.ts), [validator](../src/host/manifest.ts)). Catalog kinds `agent` and `provider` describe distribution, not execution grants ([catalog](../../plugin-catalog/README.md)). Provider artifacts use the existing site loader ([provider distribution](../../provider-plugins/README.md)). | Inventory the remaining domain-specific extension files against their existing schemas and host contracts before proposing a unified, versioned extension-kind registry. Do not collapse the two manifest formats or infer execution trust from a catalog kind. |
| SDK and range compatibility | **Completed here:** discovery and installation share validation of explicit, nonblank `sdkRange` alternatives. The [loader](../src/host/node/loader.ts) checks integrity, then the injected SDK version, then imports. Agent Plugins separately validate `hostRange` against their host extension contract, including refusal of blank alternatives ([compatibility metadata](../../agent-plugins/src/lifecycle/compatibility-metadata.ts), [compatibility](../../agent-plugins/src/lifecycle/compatibility.ts)). | Audit author-supplied ranges when extending SDK hooks; only widen ranges after compatibility is proven. Do not equate application, npm distribution, inner plugin, SDK and host-contract versions. |
| Hooks and published contracts | Hosts inject hook ids, semantics and SDK assembly through [PluginSdkBinding](../src/host/ports.ts). The generic host has a before-save filter [registry](../src/host/hook-registry.ts). Explicit route/tool/widget contributions exist; action hooks fail explicitly because no action hooks are cataloged ([SDK assembly](../src/host/capability-sdk.ts), [API](../API.md)). | Finish the remaining hook catalog/runtime contracts and call sites. Plugin-published namespaced hooks need publication, payload contracts, ownership, subscription and detach behavior; accepting arbitrary strings in a manifest is insufficient. |
| Marketplace, install and trust | The [catalog](../../plugin-catalog/README.md) provides discovery metadata and expected digests, with release-time archive checks; catalog presence grants no activation/import permission. Site installation uses package validation, digest-bound preview and atomic publication ([installer](../src/host/node/install.ts)). Agent URL installation explicitly chooses a pinned digest or trust-on-first-use ([URL installer](../../agent-plugins/src/lifecycle/install-from-url.ts)); trusted executable contributions independently require host-shipped digest admission ([trusted files](../../agent-plugins/src/lifecycle/trusted-plugin-files.ts)). | Marketplace browse/select/install orchestration remains unfinished; the [generic Marketplace tab](../../admin/src/agent-plugins/react/tabs/MarketplaceTab.tsx) is informational. Signed publisher admission and permission-growth consent require their own implementation; hashing downloaded bytes alone proves no publisher identity. Reuse existing installers and trust owners. |
| Toggles, origin and uninstall | Site [activation](../src/host/activation.ts), Agent Plugin [set-enabled](../../agent-plugins/src/lifecycle/set-enabled.ts), [compatibility/origin projection](../../agent-plugins/src/lifecycle/compatibility.ts) and [uninstall](../../agent-plugins/src/lifecycle/uninstall.ts) already exist. **Round 3:** [generic module rows](../../admin/src/agent-plugins/react/components/AgentPluginRow.tsx) keep one Installed list, label bundled origin, omit bundled removal and offer confirmed operator uninstall when the host binds the optional [lifecycle port](../../admin/src/agent-plugins/ports.ts). Consent includes archive digests and an explicit memory-deletion choice, off by default. The separate [screen rows](../../admin/src/screens/plugins/AgentPluginRow.tsx) still render disabled uninstall controls and retain Installed/Downloaded tabs ([tab hook](../../admin/src/screens/plugins/hooks/use-agent-plugin-tab.hooks.ts)). | Finish the site-facing Agent Plugins screen with the same single-list management behavior. Bind authenticated host preview/uninstall transport to existing lifecycle owners and preserve host authorization, dependent-plugin refusals, provider ownership and memory policy. The generic module has no automatic host binding or invented route; hosts without its lifecycle port retain unavailable removal. |
| Tier-2 execution | The [loader](../src/host/node/loader.ts) requires worker execution policy for Tier-2. The [proxy importer](../src/host/worker/import-seam.ts), [worker call](../src/host/worker/run-call.ts) and [worker entry wiring](../src/host/worker/start.ts) already exist. An optional [import policy](../src/host/worker/import-policy.ts) restricts package imports and explicitly trusted specifiers. Host tier policy owns installer/discovery admission. | Extend worker RPC for additional contributions before admitting them. Verify host composition uses the import policy, bounded runner and environment/resource limits. Worker execution and an import allowlist alone do not establish a sandbox for arbitrary untrusted JavaScript; retain current trust admission until that boundary is designed and proven. |

## Completed slice and compatibility impact

Malformed `sdkRange` values previously passed static validation; blank strings and unfinished OR
ranges could also pass installation as semver wildcards. They now produce the same field-specific
error during discovery and installation. Invalid packages remain listable, but discovery omits
their typed manifest so activation cannot treat them as valid. Installation refuses them before
staging or publishing bytes. Explicit `*`, ordinary comparator ranges and complete OR ranges remain
valid; a syntactically valid but incompatible range is still the loader's responsibility.

Tests were written before the corresponding implementation changes. The new manifest tests cover
invalid shapes, blank alternatives, valid syntax and collected errors. Integration tests exercise
real discovery and installation with temporary directories and an injected in-memory archive reader;
loader tests record the integrity/import/setup order for 0.x ranges. Tests have not been run locally,
per the dispatch instruction; cloud verification is required.

## Separate owner-gated scope

Custom TypeScript authoring/sealing, workerd integration and broader untrusted-code sandboxing stay
separate. This change does not activate custom code or grant a new tier. The inventory's open owner
question about retiring old publisher/plugin contracts within 0.x remains unresolved; preserve
existing aliases and contracts until that policy is settled.
