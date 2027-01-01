import type { ReadApprovalCards } from "@jini-ai/core/settings";
import type { FederationChatAttachmentPorts } from "./chat-attachments.js";
import type { FederationMessages } from "./messages.js";
import type { KnownFreeCallPort, Principal, RunRef, ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import type { McpAuthFailedError } from "./mcp-protocol.js";
import type {
  FederatedCallConfirmationOutcome, FederatedCallConfirmationRequest, FederatedCallTarget,
  FederatedGateVerdict, RemoteToolDescriptor,
} from "./ports.js";
import type { AdmittedFederatedTool, FederatedCallConfirmation } from "./trust.js";

/** What `federate` needs from a composition root. A narrow slice of `RouteDeps`, deliberately —
 * federation touches no repo, no clock, no id generator, and asking for the whole bag would imply
 * otherwise. */
/** The host's one permission evaluator. Throws to deny; checked before a remote sees arguments.
 * @complexity Determined by the injected evaluator.
 */
export type FederatedToolPermissionGate = (request: {
  readonly context: ToolExecutionContext;
  readonly permission: string;
  readonly entityType: string;
  readonly entityId: string;
}, optional?: { scope?: string }) => void | Promise<void>;

export interface FederationDeps {
  /** Ordinary uses the existing action policy. Defaults to confirmation on drift. */
  readonly changedHintsPolicy?: "ordinary" | "confirm" | "block";
  /** Defaults to confirmation for batches and ordinary policy for single attachments.
   * Transfer grants, byte checks and other call requirements always apply. */
  readonly attachmentTransferPolicy?: "ordinary" | "confirm" | "block";
  readonly chatAttachments?: FederationChatAttachmentPorts;
  readonly permissionGate?: FederatedToolPermissionGate;
  readonly messages: FederationMessages;
  readonly errorCode: string;
  readonly scope?: string;
  /**
   * A LIVENESS gate, checked before every federated call — and again after a card is approved, since
   * the card can wait long enough for a revocation to land. Optional; when absent, behaviour is
   * exactly what it was before this existed.
   *
   * ## Why a gate rather than unregistering the tools
   *
   * Nothing in this subtree unregisters anything, and that is structural rather than an omission:
   * `buildToolCatalogQuery` snapshots `registry.list({})` into a ONE-SHOT FTS index at boot, so a tool
   * removed from the registry afterwards would still be discoverable by `search_tools` and
   * `describe_tool` while no longer being executable — strictly worse than leaving it registered.
   * `trust.ts` R5's "frozen at connect" guarantee rests on the same snapshot.
   *
   * So a connection that dies mid-run cannot be taken out of the catalog. What it CAN do is refuse
   * at the call, with an error the model can act on. Without that, the failure surfaces as
   * `mcp-federation: session is closed (<reason>)` — which reads like a transient fault, so the
   * model searches, selects the same tool, fails, and searches again, burning the rest of the run on
   * a server that cannot work until a human re-authorizes it.
   *
   * The gate is checked BEFORE the permission check for one reason: "this server is disconnected"
   * is true regardless of who is asking, and reporting a permission failure to a principal who does
   * have the permission would send them looking in the wrong place.
   *
   * This is ALSO where operator REVOCATION is enforced, not just liveness: a connection deleted,
   * disabled, narrowed (allowlist or write list), or otherwise changed since admission has no way to
   * be un-registered (see this doc's own paragraph above), so every one of those must be caught here
   * instead, on every call, by re-reading the connection's current row.
   * a host module's `createExternalMcpConnectionGate` is the composition root
   * that does both jobs — the original liveness check plus this revocation re-check
   * (a host module's `rosterRefusalFor`) — and it is NOT a `ToolPolicy` deny:
   * see that gate's own doc for why a handler-side refusal, not a policy one, is what lets the model
   * see WHY rather than a fixed "denied by policy" string.
   *
   * @param call - The tool's identity as admitted (remote name, declared annotations) plus the
   *   connection's origin, so the gate can tell a preset (no row to compare against) from a roster
   *   connection (re-checked against its current row every call).
   * @param run - The calling run, with `principal`, for a gate that resolves something per call (a
   *   plugin scope). The host's adapter must pass both on to that gate.
   * @returns `"current-grants-checked"` only when it checked this call against the roster row's current
   *   allowlist and write list; anything else keeps the admitted-grants check ({@link FederatedGateVerdict}).
   * @throws Whatever the composition root's terminal error is — for OAuth connections,
   * a host module's `ExternalMcpReauthRequiredError`, whose message tells the
   * model in words not to retry. For a revoked roster connection,
   * a host module's `ExternalMcpConnectionRevokedError`.
   */
  readonly assertConnectionUsable?: ((required: { connectionId: string; call: FederatedCallTarget; run?: RunRef; principal?: Principal }) => void | FederatedGateVerdict | Promise<void | FederatedGateVerdict>) | undefined;
  /**
   * Called when a live call throws {@link McpAuthFailedError} — the remote itself rejected our
   * authentication (HTTP 401), discovered mid-session rather than at boot. HTTP 403 is a call-level
   * authorization refusal and does not invalidate credentials. Optional; when absent,
   * the `McpAuthFailedError` propagates unchanged, which is a `McpProtocolError` and reads to a
   * model like any other transient transport fault (see `assertConnectionUsable` above for why that
   * shape invites a retry loop).
   *
   * A composition root that KNOWS what "authorization" means for this connection (an OAuth-backed
   * row, today — a host module) wires this to record the durable state — so
   * `assertConnectionUsable`'s cheap row read catches the NEXT call instead of this module reaching
   * the network again — and to throw the same terminal, non-retryable error that path already uses.
   * Always throws; this module does not decide what replaces the original error.
   */
  readonly onAuthFailed?: ((required: { connectionId: string; error: McpAuthFailedError }) => Promise<never>) | undefined;
  /**
   * G3 (`trust.ts` R3): asks a human to Confirm or Cancel ONE call to a tool that is not marked
   * read-only, before anything reaches the remote. Wired by the composition root to the held-open
   * MCP-UI card (`assistant/external-mcp-call-confirmation.ts`).
   *
   * Optional only so a root with no human in the loop still type-checks: when it is absent, every
   * tool whose confirmation is not `"none"` is refused at the call and nothing is sent — fail closed,
   * never "run it anyway".
   */
  readonly confirmCall?: ((required: { context: ToolExecutionContext & ToolExecutionOptions; request: FederatedCallConfirmationRequest }) => Promise<FederatedCallConfirmationOutcome>) | undefined;
  /**
   * The host's own approval policy (e.g. publication or trash rules), asked per call. It may ADD a
   * card to a call Jini would run directly, or make a card danger-styled; it can never remove one Jini
   * requires — {@link strongestFederatedConfirmation} keeps the stronger answer. `confirmCall` is the
   * human channel and must not decide policy: a host that answers `{ confirmed: true }` without a
   * person has bypassed this rule, which is why the policy has its own port.
   */
  readonly hostConfirmation?: ((required: {
    remoteName: string;
    arguments: Readonly<Record<string, unknown>>;
    declaredAnnotations: AdmittedFederatedTool["declaredAnnotations"];
    /** For a browser companion call whose element references are known: their names on screen, in
     *  step order. Page content, so untrusted text. Absent when none is known. */
    controlNames?: readonly string[] | undefined;
  }) => FederatedCallConfirmation) | undefined;
  /** Reads the hints the operator saw when enabling this tool. Hosts bind the site scope.
   * A null row means there is no baseline. A row with undefined annotations records no hints.
   */
  readonly readEnablementHints?: (required: {
    connectionId: string;
    remoteName: string;
  }) => Promise<{ declaredAnnotations: RemoteToolDescriptor["annotations"] } | null>;
  /** Resolves the caller's current switches. Omit when the host has no settings ledger. */
  readonly readApprovalCards?: ReadApprovalCards | undefined;
  /** Calls the host knows to be free, such as a paid tool's price check. */
  readonly isKnownFreeCall?: KnownFreeCallPort | undefined;
}
