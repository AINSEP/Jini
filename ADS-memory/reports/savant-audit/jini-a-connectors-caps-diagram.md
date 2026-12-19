# Jini audit A — connectors, catalog limits and Diagram

Reviewed the seven git shows against main at `b271965ae`. Locations below refer to that tree and are relative to the repository root. A finding can be an existing defect reached by a changed path. The verdict applies to the current behavior. Security rows give only severity, class and location. Their job references use the same order as the rows.

| PR | Commit | Verdict | Decision |
| --- | --- | --- | --- |
| #103 | c79584d993 | fix | Keep the capability and optional adapters. Repair installation and UI state before wider use. |
| #104 | e1c3bc8f90 | fix | Preserve complete catalogs. Repair federation and registration. |
| #102 | 7d5d850e9d | fix | Preserve visibility and complete membership. |
| #115 | 28f743f799 | fix | Keep the reason removal. Repair schema capture. |
| #111 | 3be8d18ede | keep | Both clipping branches supply the notice. |
| #105 | d588fbdc9d | fix | Align direct and delegated reads and make cursor errors actionable. |
| #106 | 82ce2ee2b6 | fix | Keep the provider contract. Repair lifecycle, layout and fallback. |

Checked CAPABILITIES.md and its index against implementations. The connector catalog is a distinct capability with optional MCP and React entries (`packages/connectors/package.json:15-29`). Diagram ships under the existing provider package (`packages/provider-plugins/package.json:55`). No confirmed product-identity or variant-package violation of `AGENTS.md:147-153`. No modified function exceeded 10 in ESLint cyclomatic or SonarJS cognitive complexity. No confirmed executable coverage exclusion. Verification was static plus in-memory calls to the version comparator and layout function. No package suite was run.

## #103 — fix

### Security

| Severity | Class | Location |
| --- | --- | --- |
| high | Approval TOCTOU | `packages/connectors/src/tools/approval.ts:53-69`, `packages/connectors/src/tools/handlers.ts:96,122` |
| high | Endpoint policy bypass | `packages/connectors/src/catalog/normalize.ts:18-21,106-117`, `packages/connectors/src/mcp/installer.ts:181-189`, `packages/mcp/src/federation/hosted/store-input.ts:253-259` |
| medium | Sensitive data disclosure | `packages/connectors/src/core/url.ts:22-35`, `packages/connectors/src/tools/approval.ts:69,79-88`, `packages/connectors/src/tools/handlers.ts:52`, `packages/connectors/src/catalog/registry-client.ts:100-101,150-153` |
| high | Connection integrity race | `packages/connectors/src/mcp/installer.ts:115-130,202-204`, `packages/mcp/src/federation/hosted/store.ts:202`, `packages/mcp/src/federation/hosted/store.save.ts:41-49,67-74` |
| medium | Unbounded input | `packages/connectors/src/catalog/registry-client.ts:121-126`, `packages/connectors/src/catalog/normalize.ts:43-50` |
| medium | Cross-context state disclosure | `packages/connectors/src/react/hooks.ts:132-168`, `packages/connectors/src/react/ConnectorsPage.tsx:79-91` |
| medium | Argument boundary loss | `packages/connectors/src/mcp/installer.ts:94,125`, `packages/mcp/src/federation/hosted/store-input.ts:120-130` |
| medium | Target identity confusion | `packages/connectors/src/react/ConnectorsPage.tsx:67-76,218-225`, `packages/connectors/src/mcp/installer.ts:219-225` |

### Catalog

**C1 · medium — wrong version wins.** `packages/connectors/src/catalog/policy.ts:54-71` compares the entire prerelease with localeCompare. I measured −1 for 1.0.0-beta.10 versus 1.0.0-beta.2. Deduplication keeps beta.2. The registry already compares identifiers numerically in `packages/registry/src/versioning.ts:234-259` (capability at `CAPABILITIES.md:965`). Share that pure logic through a dependency-safe export, retaining the connector rules for shorthand and nonstandard versions.

**C2 · medium — stale cache can crash or answer the wrong query.** `packages/connectors/src/catalog/registry-client.ts:54-55,83-93,137-148,163-167` joins variable fields with a colon and casts the listing array unchecked. Search `a:b` with cursor `c` collides with search `a` and cursor `b:c`. A stale page containing a null listing throws at listing.publisher. Cache read/write failures also escape directly, even after a good fetch. Encode a versioned JSON tuple, validate every cached listing, treat bad data as a miss and isolate optional cache failures with coded diagnostics. Preserve a good network page.

### Installation and React

**C3 · medium — unsupported headers reported as connected.** `packages/connectors/src/catalog/normalize.ts:64-66,107-118`, `packages/connectors/src/mcp/installer.ts:98-104,184-191`, `packages/mcp/src/federation/adapter.http.ts:320`. A remote requiring X-API-Key receives only a bearer Authorization header. The adapter never consumes requiredHeaders and reports success after saving. Explicitly negotiate the bearer-only subset with the host and reject unsupported requirements before saving with CONNECTOR_UNSUPPORTED_HEADERS and the missing header names.

**C4 · medium — resume misreports availability.** `packages/connectors/src/mcp/installer.ts:162-178,207-216`. A disabled unauthenticated record still lists and resumes as connected. A stored no-auth row whose listing now requires OAuth also falls through to connected. Use one status resolver for list and resume, compare the resolved auth mode with the listing, and return an explicit disabled state or coded configuration conflict. Keep disabled rows disabled.

**C5 · medium — canceled install still writes.** `packages/connectors/src/tools/handlers.ts:96,116-122`. Abort while catalog.find is pending and resolve it afterward. The only abort check already passed and installer.connect runs. Pass the signal into install and check it after lookup immediately before dispatch. Surface a coded cancellation.

**C6 · medium — card failures disappear.** `packages/connectors/src/react/ConnectorsPage.tsx:220-225,268-271`, `packages/connectors/src/react/hooks.ts:140-146,163-167,180-184`. A rejected disconnect becomes an unhandled promise rejection. The grid ignores installer.error, including list failures. Handle both action promises, map port errors to safe coded messages, show a retryable alert and clear it on successful refresh.

**C7 · medium — stale and conflicting card state.** `packages/connectors/src/react/hooks.ts:155-168,175-185`, `packages/connectors/src/react/ConnectorsPage.tsx:96-100,121-124`. Connect, let the row load, then disconnect. The next empty list leaves lastConnect showing connected without a disconnect button. With two concurrent actions the first completion clears the second pending indicator. Track operations per target and retire optimistic results on reconciliation or disconnect.

**C8 · medium — no way to resume sign-in.** `packages/connectors/src/react/ConnectorCard.tsx:49-58`, `packages/connectors/src/react/ConnectorsPage.tsx:84-91,253-262`. Reload a saved needs_auth row. Without a transient authUrl the card renders only a span. A pasted URL absent from the grid also loses its sign-in action when the form clears. Offer a resume button that calls connect again and render the pending URL result outside the grid.

**C9 · low — fixture tests only exercise themselves.** `packages/connectors/src/ports/__tests__/ports.test.ts:41-66` implements a fake, calls that fake and checks its own constants, including copy.pageTitle. Removing copy consumption from the product leaves these assertions green. Keep the type check as a compile fixture and exercise the real page with distinctive host copy and a real handler-to-installer boundary.

## #104 — fix

| Severity | Class | Location |
| --- | --- | --- |
| high | Resource exhaustion | `packages/mcp/src/federation/mcp-protocol.ts:171-185`, `packages/mcp/src/federation/list-tools-deadline.ts:27-34`, `packages/mcp/src/federation/adapter.http.ts:393-394,478-498` |
| medium | Resource exhaustion | `packages/mcp/src/federation/mcp-protocol.ts:129-135,148-153,177` |

**F1 · medium — registration cost grows quadratically.** `packages/plugins/src/host/contributions.ts:67-71,87-96,107-108,115-116,130`. Registering 10,000 declared tools in order scans about 50 million earlier tools for duplicates plus another 50 million declaration slots. Route normalization is repeated inside both scans. Index declarations once and track accepted identities in sets per kind. Update a set only after successful capture and retain the optional aggregate limit.

## #102 — fix

| Severity | Class | Location |
| --- | --- | --- |
| medium | Resource exhaustion | `packages/daemon/src/core/tool-family.ts:45-49,65-69`, `packages/daemon/src/core/tool-target.ts:69,84-88`, `packages/daemon/src/http/delegated-tools.ts:221-224` |

Visibility remains registry-based. The scoped-registry path at `packages/daemon/src/http/delegated-tools.ts:217-220` still returns a generic miss.

## #115 — fix

The removed reason has no remaining producer. Unknown reasons still get fallback copy at `packages/admin/src/screens/settings/external-mcp-tool-drift.ts:55-63`.

**P1 · medium — raw schema errors form part of the tested API.** `packages/plugins/src/host/contributions.ts:45-56,118-123`, `packages/plugins/src/host/__tests__/unit/contributions.l121.characterization.unit.test.ts:101-104`. A schema whose toJSON returns undefined passes the first shape check and produces a native SyntaxError in JSON.parse. Cycles throw TypeError in stringify. The test explicitly requires SyntaxError. Check serialization returned a string, contain both conversions and return PLUGIN_TOOL_SCHEMA_INVALID with the plugin, tool and failed step. Keep the post-parse shape check and leave capture unchanged on failure.

## #111 — keep

No confirmed defect. Both daemon and bound searches use projectCatalogHit at `packages/mcp/src/server/tools/tool-catalog-tools.ts:196,311-313,334-347`. Both clipping exits reserve the marker, the hard cut removes a dangling high surrogate, and the exact allowance passes unchanged. Tests at `packages/mcp/src/server/tools/__tests__/tool-catalog-tools.test.ts:191-202` exercise the preview itself.

## #105 — fix

| Severity | Class | Location |
| --- | --- | --- |
| medium | Unbounded output | `packages/mcp/src/server/command-surface.ts:149-151`, `packages/mcp/src/server/tool-result-pages.ts:125-136`, `packages/mcp/src/server/tool-server.ts:450-451` |

**R1 · medium — inconsistent catalog routing.** `packages/mcp/src/server/tools/delegated-tool.ts:248-251`, `packages/mcp/src/server/tool-server.ts:433-451`. With paging enabled, invoke a locally registered describe_tool directly and via the read-only gateway without an operation ID. The two calls select different result policies for the same descriptor. The nested dispatch updates checkedMessages but leaves resolvedName pointing at the gateway. Track the effective local tool and apply the same catalog delivery policy on both paths. Preserve ordinary write refusal.

**R2 · medium — a bad offset becomes a support incident.** `packages/mcp/src/server/tool-result-pages.ts:109-115`, `packages/mcp/src/server/tool-protocol.ts:488-498`. Request one character beyond the saved length. RangeError falls into the generic incident response, so the reader cannot tell how to recover. The test at `packages/mcp/src/server/__tests__/tool-result-pages.unit.test.ts:156-161` accepts any error. Return a coded TOOL_RESULT_OFFSET_INVALID with the valid range, distinguish TOOL_RESULT_UNAVAILABLE, and assert the actual wire response.

**R3 · medium — split Unicode characters.** `packages/mcp/src/server/tool-result-pages.ts:113-115`. A supplementary character spanning the default boundary leaves a lone surrogate on each page. A consumer that encodes each page as UTF-8 before appending gets replacement characters. Keep UTF-16 offsets, cut on scalar boundaries, guarantee progress even for limit 1 and reject a manually supplied offset inside a pair with a coded repair hint.

## #106 — fix

| Severity | Class | Location |
| --- | --- | --- |
| high | Algorithmic resource exhaustion | `packages/core/src/contracts/diagrams.ts:107-110,121-125,146`, `packages/provider-plugins/src/diagram-dagre/layout.ts:152,215-217`, `packages/provider-plugins/src/diagram-dagre/render.ts:266-283` |

**D1 · high — provider failures can bypass fallback.** `packages/ui/src/features/diagrams/registry.ts:81-82`, `packages/ui/src/features/diagrams/browser.ts:129-131,156-169,198`, `packages/core/src/provider-entry/ports.ts:13-19`. A throwing supports callback on the second entry aborts selection even if the first is usable. After mount, providers also receive no onError callback for deferred failures. Guard each support check, pass a generation-bound onError, report a coded failure with provider ID, dispose once and advance to the next candidate or list.

**D2 · medium — update races readiness and other updates.** `packages/ui/src/features/diagrams/browser.ts:157-169,193-210`. While ready is pending, update can succeed on the active instance and hide the list. A later rejection of ready is discarded because the revision changed. Concurrent updates can also paint in reverse order because the revision check runs after provider work. Promote only ready instances, serialize or coalesce updates, and dispose obsolete frames. Reset failed candidates for a fresh spec so a transient failure does not permanently disable the only provider.

**D3 · medium — edges disappear behind intervening nodes.** `packages/provider-plugins/src/diagram-dagre/layout.ts:236-241,251-253`, `packages/provider-plugins/src/diagram-dagre/render.ts:277-280`. With A→B, B→C and A→C, the measured A→C route runs from (170,42) to (500,42) through B's rectangle (260,20)–(410,64). Nodes paint last, so the direct link looks like two separate edges. Route long edges through clear rank gutters and place labels on visible segments. Cover both orientations.

**D4 · medium — pan and zoom drift in letterboxed SVG.** `packages/provider-plugins/src/diagram-dagre/render.ts:190-199,214-226,260-273`, `packages/provider-plugins/src/diagram-dagre/client/styles.css:60-66`. A square viewBox in a 600×300 viewport draws with a 150px horizontal inset. The code treats the entire width as painted. A drag moves only half the requested distance. Transform screen coordinates through the inverse root SVG screen CTM, with a safe fallback for detached elements.

**D5 · medium — fallback changes the graph's meaning.** `packages/ui/src/features/diagrams/browser.ts:47-50,77-82`, `packages/ui/src/features/diagrams/contract.ts:26-30`. With no provider, bidirectional and undirected edges both display a forward arrow. Two different row relationships between the same tables become identical. Include both row references and render the actual arrow mode with end as the default.

**D6 · medium — errors lack stable codes.** `packages/ui/src/features/diagrams/browser.ts:36-38`, `packages/ui/src/renderers/diagram.tsx:15-36`, `packages/provider-plugins/src/diagram-dagre/mount.ts:14-24`. A module without mount raises TypeError. Empty, malformed, shape-invalid and dangling-reference artifacts return only prose. Add stable provider and parse codes alongside specific messages and field locations. Preserve the underlying exception as a cause for diagnostics.

**D7 · low — explicit provider and catalog disagree.** `packages/ui/src/features/diagrams/react.tsx:70-74`, `packages/ui/src/features/diagrams/catalog-manifests.ts:34-39`, `packages/ui/src/features/diagrams/registry.ts:69-72`. With enabled A and B, site default A and explicit B, the manifest advertises A while the browser prefers B. Share the pin ordering for enabled entries and keep runtime supports checks.

## Sol fix jobs

Each estimate includes tests. Security references count from the top of each PR's security table. Their acceptance cases are in the private handoff. Keep all existing large-catalog and 300-node regressions green.

| Branch | Scope and estimated changed lines | Acceptance tests |
| --- | --- | --- |
| `fix/savant-connector-approval-1219` | #103 security 1–3, 480 | Private cases 103.1–3 |
| `fix/savant-connector-store-1219` | #103 security 4 and 7, C3–4, 480 | Private cases 103.4 and 103.7. Exercise the memory repo, supported and unsupported headers, disabled rows and changed modes. |
| `fix/savant-connector-catalog-1219` | #103 security 5, C1–2, 420 | Private case 103.5. Verify beta.10 wins in either order, shorthand parity, distinct keys, corrupt cache and rejecting cache ports. |
| `fix/savant-connector-actions-1219` | #103 security 6 and 8, C5–7, 500 | Private cases 103.6 and 103.8. Abort during lookup, reject each action, complete actions in reverse order and disconnect after refresh. Assert no unhandled rejection. |
| `fix/savant-connector-resume-1219` | C8–9, 300 | Mount the real page with custom copy, reload pending sign-in, resume and complete a URL-only flow without a catalog card. |
| `fix/savant-federation-drain-1219` | #104 security 1–2, 500 | Private cases 104.1–2. Retain cursor-loop, timeout and multi-page success tests. |
| `fix/savant-plugin-capture-1219` | F1 and P1, 420 | Check declaration and duplicate lookup counts, explicit limits and failed-add rollback. Assert codes for cycles, undefined serialization and invalid round trips. Preserve large valid schemas. |
| `fix/savant-family-replies-1219` | #102 security 1, 450 | Private case 102.1. Preserve visibility and selector ranking past member 64. |
| `fix/savant-catalog-delivery-1219` | #105 security 1 and R1, 550 | Private case 105.1. Compare direct and nested discovery through a connected server and check ordinary write behavior. |
| `fix/savant-page-cursors-1219` | R2–3, 250 | Assert wire codes, EOF, evicted IDs, limit 1, mid-pair offsets and independent UTF-8 page round trips. |
| `fix/savant-diagram-indexes-1219` | #106 security 1, 400 | Private case 106.1. Retain existing layout and referential validation fixtures. |
| `fix/savant-diagram-lifecycle-1219` | D1–2 and D7, 520 | Test throwing supports, late error, pending ready rejection during update, reversed completion, retry, teardown and conflicting pins. |
| `fix/savant-diagram-geometry-1219` | D3–4, 480 | Assert no segment intersects the middle box in both directions. In a browser check pointer anchoring and drag distances in tall and wide viewports. |
| `fix/savant-diagram-feedback-1219` | D5–6, 300 | Check list text for each arrow and row pair, invalid module and each artifact failure code plus message. |
