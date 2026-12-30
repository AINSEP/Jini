import type { InvocationKey, CommandInputIssue, ToolDescriptor, ToolInputNormalizer, ToolMetadata } from '@jini-ai/core';
import type { ToolCatalogProvenance, ToolSearchEngine } from '@jini-ai/core/tool-search-ranker';
import type { CallToolResult } from './adapters/sdk-wire.js';
import type { BoundCommandCall } from './tools/delegated-tool.js';

export interface ToolCatalogSearchResponse {
  readonly hits: ReadonlyArray<ToolCatalogProvenance & {
    readonly parentToolId?: string;
    readonly readOnly?: boolean;
    readonly sideEffects?: string;
    readonly unavailableReason?: string;
    readonly id: string;
    readonly description: string;
    readonly source: string;
    readonly score: number;
    readonly signature?: string;
    readonly inputSignature?: string;
    readonly inputSchema?: unknown;
    readonly metadata?: Pick<ToolMetadata, 'approval' | 'connector'>;
  }>;
}

export type ToolCatalogHit = ToolCatalogSearchResponse['hits'][number];
type CatalogRead<T> = T | null | undefined | Promise<T | null | undefined>;
export type ToolCatalogDescriptor = Pick<ToolDescriptor, 'id' | 'description' | 'purpose' | 'readOnly' | 'inputSchema' | 'inputExample' | 'usageNotes' | 'keywords' | 'unavailableReason'> & ToolCatalogProvenance & {
  readonly sideEffects?: NonNullable<ToolDescriptor['sideEffects']> | 'unknown';
  readonly parentCall?: { readonly toolId: string; readonly input: NonNullable<ToolDescriptor['inputExample']> };
};

/** An independently ranked member whose example selects it using its parent's input contract. */
export interface CommandCatalogMember {
  readonly id: string;
  readonly parentToolId: string;
  readonly description: string;
  readonly usageNotes?: string;
  readonly parentInput: NonNullable<ToolDescriptor['inputExample']>;
}

/** Catalog reads shared by command hosts and discovery tools. */
export interface ToolCatalogBinding {
  readonly search: (required: { query: string }, options?: { limit?: number }) => CatalogRead<readonly ToolCatalogHit[]>;
  readonly describe: (required: { id: string }) => CatalogRead<ToolCatalogDescriptor>;
}

export interface CommandDefinition<Input = unknown> {
  readonly id: string;
  readonly description: string;
  readonly purpose?: string;
  readonly unavailableReason?: string;
  readonly input: Input;
  readonly example?: NonNullable<ToolDescriptor['inputExample']>;
  readonly readOnly?: boolean;
  readonly keywords?: readonly string[];
  readonly usageNotes?: string;
  readonly [extra: string]: unknown;
}

/** Optional inference aid; the original object remains the host's command. */
export function defineCommand<const Command extends CommandDefinition>(command: Command): Command { return command; }

export type SurfaceCommand = CommandDefinition | ToolDescriptor;
type Revision = string | number;
type CommandSnapshot = { readonly revision: Revision; readonly commands: readonly SurfaceCommand[] };
export type LiveCommands = (() => CommandSnapshot) | {
  readonly revision?: Revision | (() => Revision);
  readonly list: (required: Record<string, never>) => readonly SurfaceCommand[];
};

export interface CommandContext<Ctx> {
  readonly toolId: string;
  readonly command: SurfaceCommand;
  readonly context: Ctx;
  readonly signal?: AbortSignal;
}

/** Context and commands come from the host. With authenticated invocation identity, the host executor validates input. */
export type CommandDispatch<Ctx> = Omit<BoundCommandCall, 'input'> & CommandContext<Ctx> & {
  readonly input: Record<string, unknown>;
  /** Supplied by the authenticated host context for both command gateways. */
  readonly invocation?: Omit<InvocationKey, 'tool'>;
};

type CommandParseResult = { ok: true; input: unknown } | { ok: false; issues: readonly CommandInputIssue[] };

export type CommandInputParser = (required: {
  command: SurfaceCommand; input: Record<string, unknown>; inputSchema: unknown;
}) => CommandParseResult | Promise<CommandParseResult>;

export interface CommandSurfaceRequest {
  readonly name: string;
  readonly input?: unknown;
  readonly signal?: AbortSignal;
}

/** Host-only diagnostics for unavailable contracts or a rejected live revision. */
export type UnavailableTool = Pick<ToolDescriptor, 'id'> & {
  readonly source: string;
  readonly reason: string;
};

export type CommandObservation<Ctx> = {
  readonly call: CommandSurfaceRequest & { readonly context: Ctx };
  readonly result: CallToolResult;
  readonly ok: boolean;
  readonly durationMs: number;
};

export interface CommandSurfaceHost<Ctx = undefined> {
  /** The registry snapshot supplies commands to every caller. App bindings validate examples before advertising tools.
   * Commands do not need an example to be advertised. */
  readonly commands: readonly SurfaceCommand[] | LiveCommands;
  /** Optional ranking adapter. The registry supplies the command contract.
   * The same contract applies to members.
   * Member IDs can appear in search results; only this explicit lookup can identify them as members. */
  readonly catalog?: ToolCatalogBinding & {
    readonly describeMember?: (required: { id: string; context: Ctx }) => CatalogRead<CommandCatalogMember>;
  };
  /** Scoring engine for the built-in command index (used when `catalog` is absent). The shared
   * ranker still owns tokenizing, stopwords, phrase bonus and tie order; defaults to BM25F. */
  readonly searchEngine?: ToolSearchEngine;
  /** The same authorization/approval/audit/undo/idempotency path the host already uses.
   * The host also owns input-dependent authorization. */
  readonly dispatch: (call: CommandDispatch<Ctx>, context: Ctx) => unknown | Promise<unknown>;
  /** Effect-free host normalization, before published input validation. */
  readonly normalizeInput?: (call: CommandContext<Ctx> & { input: Readonly<Record<string, unknown>> }) => ReturnType<ToolInputNormalizer>;
  /** Resolve a stable invocation ID and actor from authenticated transport context.
   * Callers must reuse the ID across retries. The opted-in host dispatch validates and normalizes input. */
  readonly commandInvocation?: (context: Ctx) => Omit<InvocationKey, 'tool'> | undefined;
  /** Stable authenticated caller/run key for paging. Without it, only a stdioFor binding pages results. */
  readonly resultScope?: (context: Ctx) => string;
  /** Optional authenticated caller key shared by that caller’s legacy runs. Used for the paging quota. */
  readonly resultOwner?: (context: Ctx) => string;
  readonly observe?: (event: CommandObservation<Ctx>) => void | Promise<void>;
  /** Also offer `wait_for`, so the agent can pause for a background job without a shell. Off by default. */
  readonly includeWaitTool?: boolean;
}
