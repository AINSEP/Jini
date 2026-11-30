import { expect, it, vi } from "vitest";
import { folderPluginInstallPreviewRoute, folderPluginInstallRoute, zipPluginInstallPreviewRoute, zipPluginInstallRoute } from "../install.js";
import type { PluginInstallPreview } from "@jini-ai/core/contracts/site/host-node";

it("all four operations use their own input source and apply requires a reviewed digest before any upload read", async () => {
  const plugin = { id: "p" } as PluginInstallPreview;
  const preview = vi.fn(async () => plugin); const install = vi.fn(async () => plugin);
  const readZipUpload = vi.fn(async () => ({ ok: true as const, archive: new Uint8Array([1]) }));
  const onInstalled = vi.fn(); const authorize = vi.fn(async () => {});
  const deps = { installer: () => ({ preview, install }), readZipUpload, onInstalled };
  const context = { id: "owner" };
  const digest = `sha256-${"a".repeat(64)}`;
  await folderPluginInstallPreviewRoute.handle({ input: { body: { source: { kind: "folder", path: " folder " } }, query: {} }, deps, context, authorize });
  expect(preview).toHaveBeenLastCalledWith({ sourceDir: " folder ", replace: false });
  expect(install).not.toHaveBeenCalled(); expect(onInstalled).not.toHaveBeenCalled();
  await folderPluginInstallRoute.handle({ input: { body: { source: { kind: "folder", path: "f" }, expectedDigest: digest, replace: true }, query: {} }, deps, context, authorize });
  expect(install).toHaveBeenLastCalledWith({ sourceDir: "f", replace: true, expectedDigest: digest });
  await zipPluginInstallPreviewRoute.handle({ raw: { body: { replace: true }, query: { replace: "false" }, params: {} }, deps, context, authorize });
  expect(preview).toHaveBeenLastCalledWith({ archive: new Uint8Array([1]), replace: false });
  readZipUpload.mockClear();
  const invalid = await zipPluginInstallRoute.handle({ raw: { body: { expectedDigest: digest }, query: {}, params: {} }, deps, context, authorize });
  expect(invalid.status).toBe(400); expect(readZipUpload).not.toHaveBeenCalled();
  await zipPluginInstallRoute.handle({ raw: { body: undefined, query: { expectedDigest: digest, replace: "true" }, params: {} }, deps, context, authorize });
  expect(install).toHaveBeenLastCalledWith({ archive: new Uint8Array([1]), replace: true, expectedDigest: digest });
  expect(authorize).toHaveBeenCalledWith({ permission: "admin.plugins.enable" });
});

it("missing installer beats parser refusal", async () => {
  const readZipUpload = vi.fn(async () => ({ ok: false as const, refusal: { status: 413, code: "large", error: "large" } }));
  const response = await zipPluginInstallRoute.handle({ raw: { body: undefined, query: {}, params: {} }, deps: { installer: () => undefined, readZipUpload, onInstalled: () => {} }, context: { id: "owner" }, authorize: async () => {} });
  expect(response.status).toBe(403); expect(readZipUpload).not.toHaveBeenCalled();
});

it.each([undefined, { kind: 'url', path: '/plugin' }, { kind: 'folder', path: 3 }, { kind: 'folder', path: ' ' }])('refuses invalid folder source %j before invoking the installer', async source => {
  const preview = vi.fn();
  const result = await folderPluginInstallPreviewRoute.handle({
    input: { body: { source }, query: {} }, context: { id: 'owner' }, authorize: async () => {}, deps: { installer: () => ({ preview, install: vi.fn() }) },
  });
  expect(result).toEqual({ ok: true, value: { status: 400, body: { code: 'PLUGIN_INSTALL_INPUT_INVALID', error: 'A folder source is required.' } } });
  expect(preview.mock.calls).toEqual([]);
});

it.each([undefined, { source: { kind: 'folder', path: '/plugin' }, replace: 'true' }, { source: { kind: 'folder', path: '/plugin' }, expectedDigest: 3 }])('refuses invalid folder apply options %j before invoking the installer', async body => {
  const install = vi.fn();
  const result = await folderPluginInstallRoute.handle({ input: { body, query: {} }, context: { id: 'owner' }, authorize: async () => {},
    deps: { installer: () => ({ preview: vi.fn(), install }), onInstalled: vi.fn() },
  });
  expect(result).toEqual({ ok: true, value: { status: 400, body: { code: 'PLUGIN_INSTALL_INPUT_INVALID', error: 'Valid replacement options and the reviewed digest are required.' } } });
  expect(install.mock.calls).toEqual([]);
});

it.each(['context', 'authorize'] as const)('fails closed when install %s is missing', async missing => {
  const installer = vi.fn();
  const authorize = vi.fn(async () => {});
  await expect(folderPluginInstallPreviewRoute.handle({
    input: { body: { source: { kind: 'folder', path: '/plugin' } }, query: {} }, deps: { installer },
    ...(missing === 'context' ? { authorize } : { context: { id: 'owner' } }),
  })).rejects.toThrow('plugin install route has no authenticated principal or authorizer');
  expect(installer.mock.calls).toEqual([]);
  expect(authorize.mock.calls).toEqual([]);
});
