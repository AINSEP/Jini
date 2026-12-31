/**
 * @file Brings a host's already-finished runs into the durable run store, so reload, replay and a
 * repeated request find them. Nothing is launched: only a finished run can be imported.
 */
import type { ChatMessage } from "../../core/index.js";
import type { AcceptedRunRequest, RunIdPolicy } from "../../core/durable-runs/ports.js";
import { chatKernelTables } from "../sql/boundary.js";
import type { AssistantReplyRedactionOptions } from '../assistant-reply-redaction.js';
import type { ChatStore } from "../ports.js";
import type { ChatDatabase, ChatKernel } from "./kernel.js";
import { insertAttempt, selectAttempt } from "./durable-run-queries.js";
import { acceptedAttemptRow, lockOwnedConversation, type Deps } from "./durable-run-accepted.js";

const FINISHED: ReadonlySet<string> = new Set(["succeeded", "failed", "canceled"]);

export interface ImportedRun {
  readonly conversationId: string;
  readonly messageId: string;
  readonly runId: string;
  readonly principalId: string;
  readonly workspaceId: string;
  /** The request the host accepted; a later retry of the same input returns this run. */
  readonly request: AcceptedRunRequest;
  /** The saved reply. A message already in the chat keeps its own text and events. */
  readonly message: ChatMessage & { readonly runStatus: "succeeded" | "failed" | "canceled" };
  readonly now: number;
}

export type RunImportResult = "imported" | "already-present" | null;

/** Writes the saved reply when the chat lacks it, or binds the run to the reply it already has. */
async function saveReply({ history, run }: { history: ChatStore; run: ImportedRun }): Promise<"imported" | "already-present" | null> {
  const existing = await history.message!({ conversationId: run.conversationId, messageId: run.messageId });
  if (existing && existing.role !== "assistant") return null;
  // A reply still running belongs to whatever is running it.
  if (existing?.runStatus === "queued" || existing?.runStatus === "running") return "already-present";
  const saved = await history.appendMessage({ conversationId: run.conversationId,
    message: { ...run.message, ...existing, id: run.messageId, role: "assistant", runId: run.runId, runStatus: run.message.runStatus } });
  return saved ? "imported" : null;
}

async function importRun({ deps, run }: { deps: Deps; run: ImportedRun }): Promise<RunImportResult> {
  return deps.kernel.transaction(async () => {
    const history = await lockOwnedConversation({ deps, required: run });
    if (!history) return null;
    if (await selectAttempt({ kernel: deps.kernel, messageId: run.messageId })) return "already-present";
    const outcome = await saveReply({ history, run });
    if (outcome !== "imported") return outcome;
    await insertAttempt({ kernel: deps.kernel, values: acceptedAttemptRow({ required: run }) });
    return outcome;
  });
}

/** The import half of the durable run store, over the same kernel. `importRun` resolves `null` for a
 * conversation the principal does not own and is safe to repeat.
 * @throws Error for a run that is not finished.
 * @example createDurableRunImport({ kernel, isDaemonRunId }).importRun(run)
 */
export function createDurableRunImport<DB extends ChatDatabase>(
  { kernel, isDaemonRunId }: { kernel: ChatKernel<DB>; isDaemonRunId: RunIdPolicy }, redaction: AssistantReplyRedactionOptions = {},
) {
  const deps: Deps = { kernel: chatKernelTables<DB, ChatDatabase>({ kernel }, {}), isDaemonRunId, redaction };
  return {
    async importRun(run: ImportedRun): Promise<RunImportResult> {
      if (!FINISHED.has(run.message.runStatus)) throw new Error("Only a finished run can be imported; it must never be launched again.");
      return importRun({ deps, run });
    },
  };
}
