import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { manifestHost } from "../../__tests__/support/fixture-bindings.js";
import { installSitePlugin, previewSitePluginInstall, type PluginInstallDeps } from "../../node/install.js";
import { PLUGIN_MANIFEST_FILENAME } from "../../plugin-format.js";
import { buildPluginInstallRegistrations } from "../index.js";

test("BUG Q-JB04-25: cancelling during install inspection leaves the plugin unpublished", async () => {
  const root = await mkdtemp(join(tmpdir(), "jini-cancel-install-"));
  const sourceDir = join(root, "source");
  const installDir = join(root, "installed");
  const controller = new AbortController();
  let inspections = 0;
  try {
    await mkdir(sourceDir);
    await mkdir(installDir);
    await writeFile(join(sourceDir, PLUGIN_MANIFEST_FILENAME), JSON.stringify({
      id: "demo", name: "Demo", version: "1.0.0", sdkRange: "^0.1.0", engine: 1, tier: "tier-1",
      capabilities: [], hooks: [], fields: [], integrity: {}, extensions: { [manifestHost.identityNamespace]: { id: "vendor/demo" } },
    }));
    const deps: PluginInstallDeps = {
      ...manifestHost, installDir, builtInIds: [], repo: { listAll: async () => [] },
      archiveReader: async () => { throw new Error("unexpected archive"); },
      tierPolicy: { siteErrors: () => [], checkInstall: () => {}, allowLoad: () => true, execution: "in-process" },
      conflicts: async () => {
        if (++inspections === 2) controller.abort();
        return [];
      },
    };
    const toolId = "fixture_install";
    const [tool] = buildPluginInstallRegistrations({
      registration: { domain: "fixture", catalogModule: "fixture/install", metadata: {}, catalog: [{
        name: toolId, description: "Install a fixture", sideEffects: "mutates-durable-state",
        authorization: { permission: "fixture.install" }, inputSchema: { type: "object" },
      }] },
      workspaceId: "ws", toolId, permission: "fixture.install", entityType: "plugin",
      authorize: async () => ({ allowed: true, reason: "fixture" }),
      parseRequest: () => ({}), localInstallEnabled: () => true, installInput: async () => ({ sourceDir }),
      installer: {
        preview: (input, options) => previewSitePluginInstall({ ...input, deps: { ...deps, ...options } }),
        install: (input, options) => installSitePlugin({ ...input, deps: { ...deps, ...options } }),
      },
      riskSentence: () => "fixture package",
      messages: { localInstallDisabledNote: "disabled", installedNote: () => "installed", retryInstallHint: "retry" },
    });
    await tool!.handler({
      executionId: "exec", principal: { id: "operator" }, run: { id: "run" }, input: {}, signal: controller.signal,
    }).catch(error => { if (error !== controller.signal.reason) throw error; });

    assert.equal(controller.signal.aborted, true);
    assert.deepEqual(await readdir(installDir), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
