import type { ToolResultContentBlock } from '@jini-ai/core/contracts/tool-result-block';
import type { runAnthropicToolTurn } from './anthropic-messages.js';
import type { runOpenAiToolTurn } from './openai-chat.js';
import type { runAzureToolTurn } from './azure-chat.js';
import type { runGoogleToolTurn } from './google-messages.js';
import type { ProviderSchemaFallback, ProviderEndpoint, ProviderProtocol } from './provider-tool-policy.js';

export type { ProviderToolSnapshotOptions, ProviderSchemaFallback, ProviderEndpoint, ProviderProtocol } from './provider-tool-policy.js';
/** Existing adapters remain assignable; refresh-aware loops consume the optional projection hook. */
export interface ProviderTurnAdapters {
  readonly anthropic: typeof runAnthropicToolTurn;
  readonly openai: typeof runOpenAiToolTurn;
  readonly "openai-responses"?: typeof runOpenAiToolTurn;
  readonly azure: typeof runAzureToolTurn;
  readonly google: typeof runGoogleToolTurn;
}

/** Structural descriptors keep host registries out of the runtime dependency graph. */
export interface ProviderToolDescriptor {
  readonly id: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  /** Preserve a wire name already assigned by the run's core exposure snapshot. */
  readonly wireName?: string;
}
export interface ProviderChatMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
  /** Shared attachment pixels, translated only at the existing wire adapter seam. */
  readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
}
export type ProviderTurnEvent = {
  readonly type: "status";
  readonly label: string;
} | {
  readonly type: "text_delta";
  readonly delta: string;
} | {
  readonly type: "tool_use";
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
} | {
  readonly type: "tool_result";
  readonly toolUseId: string;
  readonly content: string;
  readonly isError: boolean;
} | {
  readonly type: "usage";
  readonly usage: Record<string, unknown> | null;
} | {
  readonly type: "error";
  readonly message: string;
} | {
  readonly type: "end";
  readonly reason: string;
  readonly status?: 'succeeded';
};
export interface ProviderToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  /** Set only for a whole-call delete the user has already approved; do not prompt again. */
  readonly deleteApproved?: true;
}
export interface ProviderToolResult {
  /** A string for an ordinary result; blocks only when the result carries an image. */
  readonly content: string | readonly ToolResultContentBlock[];
  readonly isError?: boolean;
}
/** Host-owned tool execution (e.g. bridged to a daemon `ToolExecutor` over the host's own tool
 *  surface); always supplied, the same convention every protocol adapter uses for its executor. */
export type ProviderToolExecutor = (call: ProviderToolCall) => Promise<ProviderToolResult>;
/** Raw provider call metadata: an unpublished wire name has no canonical tool ID or decoder. */
export interface ProviderUnexposedToolCall {
  readonly toolName: string;
  readonly callId: string;
  readonly input: unknown;
  readonly protocol: ProviderProtocol;
}
/** Refusal wording only; no result content, success flag, or execution capability is accepted. */
export interface ProviderToolRefusal { readonly text: string }
/** May audit the denied attempt; throws/rejections propagate and never authorize execution. */
export type ProviderUnexposedToolCallHandler = (call: ProviderUnexposedToolCall) =>
  ProviderToolRefusal | undefined | Promise<ProviderToolRefusal | undefined>;
export interface ProviderToolTurnInput<P extends ProviderEndpoint = ProviderProtocol> {
  readonly protocol: P;
  readonly adapters: ProviderTurnAdapters;
  readonly apiKey: string;
  /** `anthropic`/`openai`/`google`: a model id. `azure`: the deployment name, not a raw model id — see `AzureTurnOptions.model`'s own doc. */
  readonly model: string;
  readonly system: string;
  readonly messages: readonly ProviderChatMessage[];
  readonly tools: readonly ProviderToolDescriptor[];
  readonly executeTool: ProviderToolExecutor;
  readonly onEvent: (event: ProviderTurnEvent) => void;
}
export interface ProviderToolTurnResult {
  readonly stopReason: string | null;
  readonly toolTurns: number;
}

/** Optional turn controls; dependencies belong in the required input object. */
export interface ProviderToolTurnOptions {
  readonly deleteApproval?: import('../delete-message.js').DeleteBinding;
  /** Audit and word an unpublished call's refusal. Undefined retains the built-in text.
   * The result is always an error; this callback must never execute a tool handler.
   * @example onUnexposedToolCall: async ({ toolName, callId }) => {
   *   await auditDeniedAttempt({ toolName, callId });
   *   return { text: 'This tool is unavailable.' };
   * }
   */
  readonly onUnexposedToolCall?: ProviderUnexposedToolCallHandler;
  /** Current run-scoped descriptors; adapters refresh the projection before every request. */
  readonly getToolSnapshot?: () => readonly ProviderToolDescriptor[];
  /** Value-free diagnostic only; execution must still validate through the host executor. */
  readonly onSchemaFallback?: (event: ProviderSchemaFallback) => void;
  /** Required for `azure` (no sane global default — every Azure OpenAI resource has its own
   *  endpoint); optional for the other three protocols, which fall back to each adapter's own
   *  public default endpoint. */
  readonly baseUrl?: string;
  readonly maxTokens?: number;
  /** Overrides the provider's tool-turn limit. A meta-tool surface spends several calls (e.g.
   *  search/describe/execute) per action, so the provider default can truncate multi-step tasks;
   *  the host injects its own policy value. Omit to keep the provider default. */
  readonly maxToolTurns?: number;
  readonly signal?: AbortSignal;
  /** Appends one `Current date: ... (time zone: ...)` line to `system` (date only, no clock time, so the
   *  prompt stays cache-stable for the day). On by default; pass `false` to leave `system` untouched.
   *  `now` and `timeZone` are injectable for tests; defaults are the host clock and Intl's resolved zone. */
  readonly datePrompt?: false | { readonly now?: () => Date; readonly timeZone?: string };
}
