import { describe, expect, it, vi } from "vitest";
import { createAdminPublishRead } from "../admin-publish-read.js";
import { createAdminPublishStart } from "../publish-run.js";
import { publishFixture } from "./publish.fixture.js";
import { missingRequiredFieldMessage, planStaticPublish, readStaticPublishConfig, unknownTargetMessage } from "../adapter-plan.js";

describe("admin publish bindings", () => {
  it("logs every registry refusal while resolving a usable target config", async () => {
    const f = publishFixture();
    const registry = { ...f.registry, refusals: ["first module unavailable", "second module unavailable"] };
    const loadDeployTargets = vi.fn(async () => registry);
    const reader = createAdminPublishRead({ deps: { workspaceId: "workspace-7", loadDeployTargets, refusal: f.warn,
      unknownTargetMessage, readStaticPublishConfig, missingRequiredFieldMessage, planStaticPublish,
      inspectStaticPublish: async () => ({}) }, credentialSource: f.deps.credentialSource });
    expect(await reader.readTargetConfig({ targetId: "host", raw: { bucket: "docs" }, blankAsAbsent: true })).toEqual({
      ok: true, registry, target: f.target, config: { target: "host", bucket: "docs" },
    });
    expect(loadDeployTargets.mock.calls).toEqual([[{ workspaceId: "workspace-7" }]]);
    expect(f.warn.mock.calls).toEqual([["first module unavailable"], ["second module unavailable"]]);
  });

  it("omits absent credential guidance and tolerates a target disappearing between list and lookup", async () => {
    const f = publishFixture();
    const credential = { vendorId: "private", tokenField: "key", fields: [{ name: "key", label: "Key", required: true }] };
    const target = { ...f.target, descriptor: { ...f.target.descriptor, credential } };
    const registry = { ...f.registry, list: () => [target], get: () => undefined };
    const reader = createAdminPublishRead({ deps: { workspaceId: "w", loadDeployTargets: async () => registry, refusal: f.warn,
      unknownTargetMessage, readStaticPublishConfig, missingRequiredFieldMessage, planStaticPublish,
      inspectStaticPublish: async () => ({}) }, credentialSource: f.deps.credentialSource });
    expect(await reader.publishTargets()).toEqual([{ id: "host", label: "Studio host", defaultForNewDestination: false,
      authenticatedPreview: false, configFields: target.descriptor.configFields, credential: { tokenField: "key", fields: credential.fields } }]);
  });

  it("includes localized project copy and authenticated-preview capability in the public descriptor", async () => {
    const f = publishFixture();
    const projectName = { label: "Commit message", help: "Describe the update" };
    const i18n = { fr: { "Commit message": "Message de commit" } };
    const target = { ...f.target, descriptor: { ...f.target.descriptor, projectName, i18n },
      module: { ...f.target.module, defaultForNewDestination: true, preview: async () => ({ targetId: "host", resourceName: "docs", hostingChanges: [] }) } };
    const registry = { ...f.registry, list: () => [target], get: () => target };
    const reader = createAdminPublishRead({ deps: { workspaceId: "w", loadDeployTargets: async () => registry, refusal: f.warn,
      unknownTargetMessage, readStaticPublishConfig, missingRequiredFieldMessage, planStaticPublish,
      inspectStaticPublish: async () => ({}) }, credentialSource: f.deps.credentialSource });
    expect(await reader.publishTargets()).toEqual([{ id: "host", label: "Studio host", defaultForNewDestination: true,
      authenticatedPreview: true, configFields: target.descriptor.configFields, projectName, i18n }]);
  });

  it("bound target reads retain exact configuration refusals and the workspace's registry", async () => {
    const f = publishFixture();
    const deps: Parameters<typeof createAdminPublishRead>[0]["deps"] = {
      workspaceId: "workspace-7", loadDeployTargets: f.loadDeployTargets, refusal: f.warn,
      unknownTargetMessage, readStaticPublishConfig, missingRequiredFieldMessage, planStaticPublish,
      inspectStaticPublish: async () => ({}),
    };
    const read = createAdminPublishRead({ deps, credentialSource: f.deps.credentialSource });
    expect(await read.readTargetConfig({ targetId: "gone", raw: {}, blankAsAbsent: true })).toEqual({ ok: false, error: "publish target 'gone' is not available; choose one of: host" });
    expect(await read.readTargetConfig({ targetId: "host", raw: { bucket: 12 }, blankAsAbsent: true })).toEqual({ ok: false, error: "'bucket' must be a string" });
    expect(await read.readTargetConfig({ targetId: "host", raw: { bucket: "docs", region: " " }, blankAsAbsent: true })).toEqual({ ok: true, target: f.target, registry: f.registry, config: { target: "host", bucket: "docs" } });
    expect(f.loadDeployTargets.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ workspaceId: "workspace-7" }]));
  });

  it("public targets retain optional credential guidance and omit private vendor and module identity", async () => {
    const f = publishFixture();
    const credential = { vendorId: "private-vendor", vendorLabel: "Vendor", help: "Agent note", userHelp: "Create a key", tokenPageUrl: "https://keys.test/new", tokenField: "token", fields: [{ name: "token", label: "Token", required: true }] };
    const target = { ...f.target, descriptor: { ...f.target.descriptor, credential } };
    const registry = { ...f.registry, list: () => [target], get: () => target };
    const reader = createAdminPublishRead({ deps: { workspaceId: "ws", loadDeployTargets: async () => registry, refusal: f.warn,
      unknownTargetMessage, readStaticPublishConfig, missingRequiredFieldMessage, planStaticPublish, inspectStaticPublish: async () => ({}) }, credentialSource: f.deps.credentialSource });
    expect(await reader.publishTargets()).toEqual([{ id: "host", label: "Studio host", configFields: target.descriptor.configFields,
      defaultForNewDestination: false, authenticatedPreview: false,
      credential: { vendorLabel: "Vendor", help: "Agent note", userHelp: "Create a key", tokenPageUrl: "https://keys.test/new", tokenField: "token", fields: credential.fields } }]);
  });
  it("keeps registry refusal logging and public target projection in the read owner", async () => {
    const refusal = vi.fn();
    const reader = createAdminPublishRead({ deps: { workspaceId: "ws", loadDeployTargets: async () => ({ refusals: ["module unavailable"], list: () => [], get: () => undefined }), refusal } as unknown as Parameters<typeof createAdminPublishRead>[0]["deps"], credentialSource: {} as Parameters<typeof createAdminPublishRead>[0]["credentialSource"] });
    expect(await reader.publishTargets()).toEqual([]);
    expect(refusal).toHaveBeenCalledWith("module unavailable");
  });

  it("passes the selected credential into the same injected run owner without awaiting settlement", () => {
    const snapshot = { status: "running" as const, startedAtIso: "now", finishedAtIso: null, target: "target" };
    const start = vi.fn<Parameters<typeof createAdminPublishStart>[0]["start"]>(() => snapshot);
    const binding = createAdminPublishStart({ start, deps: {}, input: { workspaceId: "ws", publishOutputRootDir: "/publish", idGen: {}, exportSiteBound: {} }, clock: {}, historyStore: {} } as unknown as Parameters<typeof createAdminPublishStart>[0]);
    const result = binding({ principal: { id: "owner" }, parsed: { projectName: "project", credentialId: "chosen" }, config: { target: "target" } });
    expect(result).toBe(snapshot);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ input: { workspaceId: "ws", projectName: "project", credentialId: "chosen", productEvent: { userId: "owner", source: "admin" } } });
  });
});
