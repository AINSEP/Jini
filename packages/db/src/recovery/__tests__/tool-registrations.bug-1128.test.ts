import { expect, test, vi } from "vitest";
import { toolMetadata } from "@jini-ai/core/tool-metadata/recovery";
import { humanConfirmedHandler, type ToolExecutionContext } from "@jini-ai/core";
import { createRecoveryAgentToolCatalog } from "../agent-tools.js";
import { buildRecoveryRegistrations, type RecoveryToolDeps, type RecoveryToolHost } from "../tool-registrations.js";

test("BUG J-B29: a successful confirmation without a token refuses before acquiring the restore lock", async () => {
  const ctx: ToolExecutionContext = { executionId: "exec", principal: { id: "human" }, run: { id: "run" }, signal: new AbortController().signal, input: { restorePointId: "point" } };
  const deps: RecoveryToolDeps = {
    workspaceId: "site", clock: { nowMs: () => 0 }, authorize: vi.fn(),
    dbOps: { getCapabilities: vi.fn().mockResolvedValue({ restorePoint: { costClass: "cheap", kind: "snapshot" } }) },
    restorePointsRepo: { list: async () => [] }, siteStatusRepo: { get: vi.fn() },
    disclosureWatermarkSource: { getBaseline: vi.fn().mockResolvedValue({ available: false }), getCategoryCounts: vi.fn() },
    deepLinkRestorePointLookup: { findRestorePointById: vi.fn() },
  };
  const confirm = vi.fn<RecoveryToolHost<RecoveryToolDeps>["confirm"]>(async () => ({ ok: true, value: {} }));
  const acquireOperationLock = vi.fn<RecoveryToolHost<RecoveryToolDeps>["operationLock"]["acquireOperationLock"]>(
    async () => ({ ok: true, value: { siteId: "site", operationKind: "restore", acquiredAt: "now" } }));
  const execute = vi.fn<RecoveryToolHost<RecoveryToolDeps>["execute"]>(
    async () => ({ ok: true, value: { restoreRunId: "run-a", state: "RESTORED" } }));
  const host: RecoveryToolHost<RecoveryToolDeps> = {
    catalog: createRecoveryAgentToolCatalog({ backupWorkflowGuidance: "backup", restorePointIdSource: "list" }),
    metadata: toolMetadata, catalogModule: "host/recovery", readPermission: "read", restorePermission: "restore", coveredCategories: [],
    capabilityGuidance: { fullSiteBackup: { discoveryTool: "discover", planTool: "plan", pushTool: "push", guidance: "backup" }, portableExport: { href: "/export", guidance: "export" } },
    refuseUnexpectedKeys: vi.fn(), authorize: async () => {}, buildRestoreHooks: vi.fn(),
    plan: async () => ({ ok: true, value: { planId: "plan", planHash: "hash" } }),
    confirm, execute, operationLock: { acquireOperationLock, releaseOperationLock: async () => {} }, isOperationInFlight: () => false,
    describe: vi.fn(),
    confirmedRestore: ({ prepare, run }) => humanConfirmedHandler({ prepare, askHuman: async () => ({ confirmed: true }), run }),
  };
  const surfaces = { surfaceExchanges: { open: vi.fn(), deliver: vi.fn(), findTypedAnswerTarget: vi.fn(), size: vi.fn() } };
  const tool = buildRecoveryRegistrations({ deps, surfaces, host }).find(row => row.descriptor.id === "backup_execute_restore")!;

  const outcome = await tool.handler(ctx, { emitSurface: vi.fn() }).then(() => "restored", () => "refused");

  expect(confirm).toHaveBeenCalledTimes(1);
  expect({ outcome, locks: acquireOperationLock.mock.calls, executions: execute.mock.calls.length })
    .toEqual({ outcome: "refused", locks: [], executions: 0 });
});
