import type { AccessApprovalDescription } from "../../approval.js";
import type { HumanConfirmer } from "../../registration-kit.js";
import type { ToolExecutionContext, ToolExecutionOptions } from "../../tool-registry.js";
import type { SurfaceDetail } from "../cards.js";
import type { ChatDeleteSurfaceDeps } from "./daemon-surface-exchanges.js";

export interface HumanConfirmSpec {
  /** The calling tool's own id — the click is routed back to it, so it must be allowlisted. */
  readonly toolId: string;
  /** Fixed access changes, rendered through the common card and always approved afresh. */
  readonly access?: AccessApprovalDescription;
  /** Prefix for the refusal code when no human can be asked, e.g. `"WEBHOOKS"`. */
  readonly errorCode: string;
  readonly title: string;
  readonly description?: string;
  /** Jini renders structured JSON values, optional previous snapshots and explicit field labels. */
  readonly details: readonly SurfaceDetail[];
  readonly detailDisclosure?: { readonly label: string; readonly details: readonly SurfaceDetail[] };
  readonly warning?: string;
  /** Plain explanation in a neutral box; `warning` stays the red callout for real danger. */
  readonly notice?: string;
  /** Resource ids in `access` whose facts the card's own `details` already state: left out of the rows, never out of the approval. */
  readonly accessRowsStatedInDetails?: readonly string[];
  readonly danger?: boolean;
  /** Require a fresh visible card answered by the person. */
  readonly humanOnly?: boolean;
  /** Give a run-bound card the idle and maximum lifetimes. Without it the card waits while its run lives. */
  readonly timed?: boolean;
  /** Keep this title and description when the assistant supplies its own wording for the call. */
  readonly keepHostCopy?: boolean;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  /**
   * Further affirmative buttons after confirm ("Allow for this chat", say). Each one confirms exactly
   * as confirm does — same dwell, same one-call lock — and also posts its `choice`, which comes back
   * as {@link HumanConfirmOutcome}'s `choice`. A `choice` that is not one of these is ignored, so a
   * forged answer can never widen what the person was offered.
   */
  readonly alternatives?: readonly HumanConfirmAlternative[];
}

/** One extra affirmative button — see {@link HumanConfirmSpec.alternatives}. */
export interface HumanConfirmAlternative {
  /** The button's handle, a lowercase `[a-z0-9-]` id other than `confirm`/`cancel`. */
  readonly id: string;
  readonly label: string;
  /** What this button answers, reported back as the outcome's `choice`. */
  readonly choice: string;
}

/** The domain steps supplied to a host's human-confirmation handler. */
export interface HumanConfirmToolSteps<Prepared> {
  surfaces: ChatDeleteSurfaceDeps;
  prepare(input: { ctx: ToolExecutionContext }, optional: ToolExecutionOptions): Promise<Prepared>;
  describe(input: { ctx: ToolExecutionContext; prepared: Prepared }): HumanConfirmSpec | Promise<HumanConfirmSpec>;
  run(input: { ctx: ToolExecutionContext; prepared: Prepared; confirmer: HumanConfirmer; choice?: string }, optional: ToolExecutionOptions): Promise<unknown>;
}
