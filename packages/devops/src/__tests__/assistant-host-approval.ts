/** A host with no execution delegate: the real assistant executor plus the shared approval policy. */
import { applyApprovalPolicy, createToolRegistry, type ToolRegistration } from "@jini-ai/core";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createAssistantToolExecutor } from "@jini-ai/daemon/tool-recovery";

export async function runInAssistantHost({ registration, input, hostAsks }: { registration: ToolRegistration; input: unknown; hostAsks: boolean }) {
  const actionClass = registration.descriptor.metadata!.approval!.class;
  const cards: string[] = [];
  const registry = createToolRegistry({});
  registry.register(applyApprovalPolicy({
    registration: { ...registration, policy: { authorize: () => "allow" } },
    classify: () => actionClass,
    asks: () => hostAsks,
    describe: async () => registration.descriptor.id,
    askHuman: async ({ description }) => { cards.push(description); return { confirmed: true }; },
    notConfirmed: ({ reason }) => ({ reason }),
  }, { precondition: "stateless" }));
  const executor = createAssistantToolExecutor({
    registry,
    surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}, {}), clock: { nowMs: () => Date.now() },
      idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" }),
    newExecutionId: () => "execution",
    recoveryToolId: "host-recovery",
    containsSecret: () => false,
    assertCredentialFreeField: () => {},
    readOnlyMessages: { unverifiableMessage: "cannot verify", toolRefusalMessage: () => "write refused", unknownToolMessage: () => "unknown tool" },
    formatReadOnlyRemedyRefusal: ({ refusal }) => refusal,
    buildRecoveryForm: () => ({}),
    toolFailures: { mintErrorId: () => "ERR-AAAA-BBBB-CCCC-DDDD", redactSecretShapes: ({ text }) => ({ text, redactions: 0 }) },
    reporter: createRecordingReporter({ ids: [], iso: "2026-11-25T00:00:00.000Z" }).reporter,
  });
  const stop = new AbortController();
  const call = executor.execute({ principal: { id: "actor-1" }, run: { id: "run-1" }, toolId: registration.descriptor.id, input }, { signal: stop.signal });
  // A call parked in the executor never settles by itself; abort it so the test can report it.
  let parked = false;
  const timer = setTimeout(() => { parked = true; stop.abort(); }, 500);
  const result = await call.finally(() => clearTimeout(timer));
  return { parked, status: result.status, cards };
}
