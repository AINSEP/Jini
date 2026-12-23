export type DeleteTargetKind = 'file' | 'dir' | 'symlink' | 'missing';
export interface ResolvedDeleteTarget {
  readonly requestedPath: string;
  readonly realPath: string;
  readonly linkTarget?: string;
  readonly exists: boolean;
  readonly kind: DeleteTargetKind;
  readonly sizeOrEntryCount?: number;
  readonly fingerprint?: string;
  readonly source: { kind: 'mcp'; tool: string } | { kind: 'shell'; command: string } | { kind: 'native'; tool: string };
}
export type DeleteApprovalProposal =
  | {
      readonly mode: 'targets';
      readonly targets: readonly ResolvedDeleteTarget[];
      /** Whole-call mode only: each original delete call with the paths it named. */
      readonly calls?: readonly DeleteProposalCall[];
    }
  | { readonly mode: 'raw-command'; readonly command: string; readonly cwd: string; readonly reason: string };
export interface DeleteProposalCall {
  readonly name: string;
  readonly input: unknown;
  readonly paths: readonly string[];
}
export interface DeleteApprovalDecision {
  readonly approved: boolean;
  /** Optional canonical ancestor of an approved provider target, for this turn only; or the approved command folder. */
  readonly allowDirectoryForTurn?: string;
  readonly reason?: string;
  /** The card timed out with no answer. Refuses the delete whatever `approved` says; a `reason` of
   * exactly `'expired'` (the engine's approval answer) means the same. */
  readonly expired?: boolean;
}
export interface DeleteContext {
  readonly turnId: string;
  readonly workspaceRoot: string;
  readonly signal: AbortSignal;
}
export interface DeleteApprovalPort {
  requestApproval(proposal: DeleteApprovalProposal, ctx: DeleteContext): Promise<DeleteApprovalDecision>;
  validatePath?(realPath: string, workspaceRoot: string): Promise<{ ok: true } | { ok: false; path: string; code: string; reason: string }>;
}
