import { createAdminPublishStart } from "../publish-run.js";
import { describe, expect, it, vi } from "vitest";
import { createAdminPublishStart } from "../publish-run.js";
import { publishTargetsFor } from "../admin-publish-read.js";
import { createAdminPublishStart } from "../publish-run.js";

describe("admin publish bindings", () => {
  it("keeps registry refusal logging and public target projection in the read owner", async () => {
    const refusal = vi.fn();
    const targets = publishTargetsFor({ deps: { workspaceId: "ws", loadDeployTargets: async () => ({ refusals: ["module unavailable"], list: () => [], get: () => undefined }), refusal } as unknown as Parameters<typeof publishTargetsFor>[0]["deps"] });
    expect(await targets()).toEqual([]);
    expect(refusal).toHaveBeenCalledWith("module unavailable");
  });  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });
  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });
  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });
  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });

  it("forwards the host ports unchanged and preserves the exact credential selection", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const required = {
      start, deps: {}, input: { workspaceId: "site", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} },
      clock: {}, historyStore: {},
    } as unknown as Parameters<typeof createAdminPublishStart>[0];
    const config = { target: "target" };
    const result = createAdminPublishStart(required)({
      principal: { id: "operator" }, parsed: { projectName: "project", credentialId: " selected " }, config,
    });
    expect(result).toBe(snapshot);
    expect(start).toHaveBeenCalledTimes(1);
    const call = start.mock.calls[0]![0];
    expect(call.deps).toBe(required.deps);
    expect(call.clock).toBe(required.clock);
    expect(call.historyStore).toBe(required.historyStore);
    expect(call.input).toEqual({ ...required.input, config, projectName: "project", credentialId: " selected ",
      productEvent: { userId: "operator", source: "admin" } });
  });

  it("leaves an omitted connection absent so the host credential source owns default selection", () => {
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>();
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "site" }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    binding({ principal: { id: "owner" }, parsed: { projectName: "project" }, config: { target: "target" } });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]![0].input).not.toHaveProperty("credentialId");
  });

  it.each([null, 7, "", " "])("refuses an invalid selected connection %j before the run starts", credentialId => {
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>();
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "site" }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    expect(() => binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId }, config: { target: "target" } }))
      .toThrow("credentialId must be a non-empty string");
    expect(start).not.toHaveBeenCalled();
  });
});

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });
