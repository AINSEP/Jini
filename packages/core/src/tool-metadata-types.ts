/** Domain registrations own these declarations; projections never infer risk or authorization. */
export interface ToolApprovalMetadata {
  readonly class: 'read' | 'edit' | 'trash' | 'delete' | 'restore-over-existing' | 'publish' | 'replace-secret' | 'escalation';
  /**
   * A declaration about where an approval card comes from. It does not raise one by itself; the
   * executor's own gate reads `ToolDescriptor.requiresConfirmation`, not this field.
   *
   * - `'policy'`: the host decides. It wraps the registration with `applyApprovalPolicy` from
   *   `@jini-ai/core`. With no wrapper (or other host gate) the tool runs with no card.
   * - `'plan'`: the tool's own flow is expected to plan the change and ask. Nothing checks that a
   *   given registration does, so a direct registration of the same id can run with no card.
   * - `'direct'`: no card is declared. A host rule, or the handler itself, may still ask.
   *
   * `projectToolMetadata` lists `'policy'`, `'plan'` and any entry with a {@link rule} in
   * `policyConfirmationIds` for the host to act on. Plugin-contributed tools differ: their
   * descriptor gets `requiresConfirmation` for any value but `'direct'`, so the executor asks.
   */
  readonly confirmation: 'direct' | 'policy' | 'plan';
  readonly input?: 'human-form';
  /** A `'delete'` class action that is more than a delete, so "delete without asking" leaves it asking. */
  readonly asksAlways?: true;
  /** Host-owned input classification rule, separate from the declared side effects. */
  readonly rule?: string;
}

export interface ToolMetadata<A extends ToolApprovalMetadata = ToolApprovalMetadata> {
  /** Human-facing action name and optional button verb; presentation only, never authority. */
  readonly title?: string;
  /** Public federation provenance only; credentials, complete URLs and command arguments are excluded. */
  readonly mcpSource?: { readonly id: string; readonly host: string; readonly pluginId?: string };
  /** Plain-language consequence shown before approval; never used to classify or authorize. */
  readonly summary?: string;
  readonly actionVerb?: string;
  /** Installed guidance capabilities needed by a writer; independent of permission and risk. */
  readonly guidanceCapabilities?: readonly string[];
  readonly search?: {
    readonly keywords?: string;
    readonly queries?: readonly string[];
    /** Registered compatibility tools that index individual actions of this tool. */
    readonly aliases?: readonly string[];
    /** Literal capability names that can be looked up even without keyword enrichment. */
    readonly names?: readonly string[];
  };
  /** Host-verified connector discovery state; descriptive only, never an execution grant. */
  readonly connector?: { readonly id: string; readonly status: 'stale' | 'verified'; readonly verifiedAt: string };
  readonly approval?: A;
  /** Closed set of variants of a required string enum in the tool's input schema. */
  readonly actionVariants?: { readonly inputKey: string; readonly values: readonly string[] };
  /** One complete set of public example arguments. */
  readonly example?: Readonly<Record<string, unknown>>;
  /** Tool id that reads the identifiers needed for the action. */
  readonly prerequisiteRead?: string;
  /** Legacy host scope metadata. A host can enforce its own policy at dispatch. */
  readonly callerScope?: 'host' | 'host-only' | 'authenticated-frontend';
  /** Name of the result field carrying the reference the caller can use next. */
  readonly resultReference?: string;
  readonly mcpUi?: { readonly redeemable?: boolean; readonly exchangeOnly?: boolean; readonly secretField?: { readonly secret: true } };
}

export type ToolMetadataById<A extends ToolApprovalMetadata = ToolApprovalMetadata> = Readonly<Record<string, ToolMetadata<A>>>;

export interface ToolApprovalFact {
  readonly label: string;
  readonly value: string;
}
