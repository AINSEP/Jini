// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AdminDisclosureResult, AdminRestorePoint } from "../../../core/index.js";
import type { RestoreFlowPort } from "../restore-flow-port.hooks.js";
import { useRestoreFlow } from "../use-restore-flow.hooks.js";

it("BUG J-B11: keeps the current restore point's disclosure when an older read finishes", async () => {
  let resolveOld!: (disclosure: AdminDisclosureResult) => void;
  const old = new Promise<AdminDisclosureResult>(resolve => { resolveOld = resolve; });
  const current: AdminDisclosureResult = { partial: true, watermarkBaselineAvailable: true, counts: { posts: 2 } };
  const unexpected = async () => { throw new Error("unexpected restore operation"); };
  const computeRecoveryDisclosure = vi.fn<RestoreFlowPort["computeRecoveryDisclosure"]>(({ restorePointId }) => {
    if (restorePointId === "a") return old;
    if (restorePointId === "b") return Promise.resolve(current);
    return unexpected();
  });
  const port: RestoreFlowPort = {
    computeRecoveryDisclosure, planRestore: unexpected, confirmRestore: unexpected, executeRestore: unexpected,
  };
  const host = { useLocale: () => "en", describeError: ({ fallback }: { fallback: string }) => fallback };
  const point: AdminRestorePoint = { id: "a", trigger: "manual", costClass: "cheap", kind: "snapshot", watermarkAtCapture: 1, createdAt: "2026-11-01T00:00:00Z" };
  const { result, rerender } = renderHook(({ point }) => useRestoreFlow({ point, port, host }), { initialProps: { point } });
  await act(async () => { rerender({ point: { ...point, id: "b" } }); });
  expect(computeRecoveryDisclosure.mock.calls).toEqual([[{ restorePointId: "a" }], [{ restorePointId: "b" }]]);
  expect(result.current.disclosure).toEqual({ partial: true, watermarkBaselineAvailable: true, counts: { posts: 2 } });
  await act(async () => { resolveOld({ partial: true, watermarkBaselineAvailable: true, counts: { posts: 9 } }); });
  expect(result.current.disclosure).toEqual({ partial: true, watermarkBaselineAvailable: true, counts: { posts: 2 } });
});
