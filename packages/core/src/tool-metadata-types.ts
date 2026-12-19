/** Domain registrations own these declarations; projections never infer risk or authorization. */
export interface ToolApprovalMetadata {
  readonly class: 'read' | 'edit' | 'trash' | 'delete' | 'restore-over-existing' | 'publish' | 'replace-secret' | 'escalation';
  readonly confirmation: 'direct' | 'policy' | 'plan';
  readonly input?: 'human-form';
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
  /** Authenticated frontend tools belong to the bound session that owns their data.
   * Host-only tools never enter model discovery or dispatch. */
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
