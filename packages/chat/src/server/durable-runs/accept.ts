import { RunInputConflictError } from "../../core/durable-runs/input-conflict.js";
import type { AcceptedRunRequest, DurableLaunch, DurableRun, DurableRunStore } from "../../core/durable-runs/ports.js";

export function durableLaunch({ run, request }: Pick<DurableLaunch, "run" | "request">): DurableLaunch {
  const { workspaceId, principalId, conversationId } = run;
  return { run, request, ...(principalId ? { liveChat: { workspaceId, principalId, chatId: conversationId } } : {}) };
}

export interface RunAcceptancePorts {
  /** Compare stored input with the sanitized retry when a host store deduplicates by reply ID alone. */
  readonly sameInput?: (input: { saved: AcceptedRunRequest; incoming: AcceptedRunRequest }) => boolean;
  readonly store: DurableRunStore;
  /** Sanitize the host envelope before it is durably accepted. */
  readonly sanitizeContextRef: (required: { contextRef: string }, optional: {}) => string;
  readonly now: () => number;
  readonly mintRunId: () => string;
  readonly launch: (required: DurableLaunch, optional: {}) => Promise<void>;
  /** Observes only a newly committed logical run; replays and recovery never invoke it. */
  readonly onAccepted?: (required: { run: DurableRun }, optional: {}) => void;
  readonly attach: (required: DurableRun, optional: {}) => void;
}

function observeAcceptance(ports: RunAcceptancePorts, run: DurableRun, runId: string, request: AcceptedRunRequest) {
  if (run.runId !== runId && ports.sameInput && !ports.sameInput({ saved: run.request, incoming: request })) {
    throw new RunInputConflictError({ runId: run.runId });
  }
  if (run.runId === runId) {
    try { ports.onAccepted?.({ run }, {}); }
    catch { /* An optional observer cannot prevent dispatch of a committed run. */ }
  }
}

function readyForDispatch(run: DurableRun) {
  return run.message.runStatus === "queued" && run.recoveryCount === 0 && !run.cancelReason;
}

export function createRunAcceptance(ports: RunAcceptancePorts, _optional = {}) {
  return {
    async accept(required: { principalId: string; workspaceId: string; conversationId: string; messageId: string; request: AcceptedRunRequest }, _options = {}) {
      const request = { ...required.request, contextRef: ports.sanitizeContextRef({ contextRef: required.request.contextRef }, {}) };
      const runId = ports.mintRunId();
      const run = await ports.store.accept({ ...required, request, runId, now: ports.now() }, {});
      if (!run) return null;
      observeAcceptance(ports, run, runId, request);
      // The stub and accepted input are committed BEFORE dispatch. The daemon uses the stored
      // attempt id as its idempotency key, so duplicate POSTs cannot start two executors.
      if (readyForDispatch(run)) {
        try { await ports.launch(durableLaunch({ run, request: run.request }), {}); }
        catch { /* The accepted attempt is recoverable even if its response was lost. */ }
      }
      ports.attach(run, {});
      return run;
    },
  };
}
