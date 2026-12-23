import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { ToolInputError, type ToolExecutionContext } from "@jini-ai/core";
import type { AgentPluginUninstallPreview } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";
import { FileLockTimeoutError } from "@jini-ai/core/contracts/runtime";
import { AgentPluginActivationsBusyError, AgentPluginActivationsUnreadableError, AgentPluginScopeActivationsUnreadableError } from "../../lifecycle/index.js";
import { AgentPluginUpdateError } from "../../core/update-error.js";
import { AgentPluginChangedSincePreviewError, AgentPluginNotFoundError, AgentPluginNotUninstallableError } from "../../lifecycle/uninstall.js";
import { runAgentPluginUninstall, type AgentPluginUninstallHost, type AgentPluginUninstallToolDeps } from "../uninstall-tool.js";

/** The host's copy: the engine names no product or host tool in a note, so every one comes from here. */
const copy = { productName: "Acme", uninstallToolName: "acme_uninstall", externalMcpSettingsPath: "Settings → Acme MCP" };
const preview = { pluginId: "notes" } as unknown as AgentPluginUninstallPreview;
const ctx: ToolExecutionContext = {
  executionId: "exec-1", principal: { id: "owner" } as ToolExecutionContext["principal"], run: { id: "run-1" } as ToolExecutionContext["run"],
  input: { pluginId: "notes" }, signal: new AbortController().signal,
};

function hostWith(overrides: Partial<AgentPluginUninstallHost> = {}): { host: AgentPluginUninstallHost; uninstalled: string[] } {
  const uninstalled: string[] = [];
  const host: AgentPluginUninstallHost = {
    previewAgentPluginUninstall: async () => preview,
    uninstallAgentPlugin: async (request) => { uninstalled.push(`host:${request.pluginId}`); return { pluginId: request.pluginId, removedDigests: ["d1"] } as never; },
    // The approval owner confirms at once: these tests cover this branch, not the dialog.
    approvalToolHandler: ({ prepare, run }) => async (approvedCtx, options = {}) => run({ ctx: approvedCtx, prepared: await prepare({ ctx: approvedCtx }, options) }, options),
    notConfirmedResult: () => ({ cancelled: true, note: "declined" }),
    describeApproval: () => ({ toolId: "acme_uninstall", errorCode: "X", title: "t", details: [], confirmLabel: "ok" }),
    copy,
    reportRefusal: () => {},
    ...overrides,
  };
  return { host, uninstalled };
}

function depsWith(host: AgentPluginUninstallHost, extra: Partial<AgentPluginUninstallToolDeps> = {}): AgentPluginUninstallToolDeps {
  return {
    agentPluginLayout: {} as AgentPluginUninstallToolDeps["agentPluginLayout"], workspaceId: "ws-1",
    authorize: async () => ({ allowed: true, reason: "test" }),
    preferences: { locale: async () => "en" }, uninstallHost: host, ...extra,
  };
}

test("a confirmed uninstall runs the host's lifecycle write and names the host's product and settings path", async () => {
  const { host, uninstalled } = hostWith();
  const result = await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" }) as { uninstalled: boolean; note: string };
  assert.deepEqual(uninstalled, ["host:notes"]);
  assert.equal(result.uninstalled, true);
  assert.match(result.note, /until Acme restarts/);
  assert.match(result.note, /under Settings → Acme MCP\.$/);
});

test("the deps' own uninstall owner wins over the host default", async () => {
  const { host, uninstalled } = hostWith();
  const own = async (request: { pluginId: string }) => { uninstalled.push(`deps:${request.pluginId}`); return { pluginId: request.pluginId, removedDigests: [] } as never; };
  await runAgentPluginUninstall({ routeDeps: depsWith(host, { uninstallAgentPlugin: own }), surfaces: {} as never, ctx, pluginId: "notes" });
  assert.deepEqual(uninstalled, ["deps:notes"]);
});

test("a busy activation record is a not-removed result whose note names the host's product", async () => {
  const { host, uninstalled } = hostWith({ previewAgentPluginUninstall: async () => { throw new AgentPluginActivationsBusyError({ lockPath: "/x.lock", holder: undefined, lost: false }); } });
  const result = await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" }) as { reason: string; note: string };
  assert.equal(result.reason, "activations-busy");
  assert.match(result.note, /another Acme process was writing/);
  assert.deepEqual(uninstalled, []);
});

test("a pending update tells the model to restart the host's product", async () => {
  const { host } = hostWith({ previewAgentPluginUninstall: async () => { throw new AgentPluginUpdateError({ code: "PLUGIN_UPDATE_PENDING", message: "pending" }); } });
  const result = await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" }) as { reason: string; note: string };
  assert.equal(result.reason, "update-pending");
  assert.match(result.note, /Tell the user to restart Acme \(recovery runs at start\)/);
});

test("each locked or unreadable refusal goes to the host's reporter with the raw error, never the console", async () => {
  const cases = [
    { reason: "activations-busy", error: new AgentPluginActivationsBusyError({ lockPath: "/x.lock", holder: undefined, lost: false }) },
    { reason: "plugin-busy", error: new FileLockTimeoutError({ lockPath: "/state.lock", holder: undefined, waitedMs: 5 }) },
    { reason: "activations-unreadable", error: new AgentPluginActivationsUnreadableError({ filePath: "/activations.json", reason: "bad json" }) },
    { reason: "activations-unreadable", error: new AgentPluginScopeActivationsUnreadableError({ filePath: "/scope-activations.json", reason: "bad json" }) },
  ] as const;
  const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const { reason, error } of cases) {
      const reports: unknown[] = [];
      const { host } = hostWith({ previewAgentPluginUninstall: async () => { throw error; }, reportRefusal: (refusal) => { reports.push(refusal); } });
      const result = await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" }) as { reason: string; note: string };
      assert.equal(result.reason, reason);
      assert.deepEqual(reports, [{ pluginId: "notes", reason, error }]);
      // The note stays path-free: the path-bearing message reached only the reporter.
      assert.doesNotMatch(result.note, /\/x\.lock|\/state\.lock|\/activations\.json/);
    }
    assert.equal(consoleWarn.mock.calls.length, 0);
  } finally { consoleWarn.mockRestore(); }
});

test("a revision swap after approval tells the user to approve the new snapshot", async () => {
  const uninstall = vi.fn<AgentPluginUninstallHost["uninstallAgentPlugin"]>(async () => {
    throw new AgentPluginChangedSincePreviewError({ message: "installed revision changed" });
  });
  const { host } = hostWith({ uninstallAgentPlugin: uninstall });
  const result = await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" });
  assert.deepEqual(result, {
    uninstalled: false, cancelled: false, pluginId: "notes", restartRequired: false, reason: "changed-since-confirmation",
    note: "'notes' changed after the user was asked: the installed archives are no longer the ones the confirmation showed. Nothing was removed. Call acme_uninstall again with family 'agent-plugin' so the user can review and confirm what is installed now.",
  });
  assert.equal(uninstall.mock.calls[0]?.[1]?.confirmedPreview, preview);
});

test("an unreadable recovery record calls for manual repair, not repeated restarts", async () => {
  const { host, uninstalled } = hostWith({ previewAgentPluginUninstall: async () => {
    throw new AgentPluginUpdateError({ code: "PLUGIN_UPDATE_JOURNAL_UNREADABLE", message: "/private/workspace/update.json" });
  } });
  const result = await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" });
  assert.deepEqual(result, {
    uninstalled: false, cancelled: false, pluginId: "notes", restartRequired: false, reason: "update-pending", code: "PLUGIN_UPDATE_JOURNAL_UNREADABLE",
    note: "Nothing was removed: an interrupted update of 'notes' is still waiting to be recovered, so it was NOT uninstalled. Its update recovery record needs manual repair (PLUGIN_UPDATE_JOURNAL_UNREADABLE); restarting Acme will not fix it. Tell the user an operator has to repair it first.",
  });
  assert.deepEqual(uninstalled, []);
});

test.each([AgentPluginNotFoundError, AgentPluginNotUninstallableError])(
  "maps a named uninstall refusal to a tool input error (%s)", async ErrorClass => {
    const { host } = hostWith({ uninstallAgentPlugin: async () => { throw new ErrorClass({ message: "Choose a removable installed plugin" }); } });
    await assert.rejects(runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" }),
      error => error instanceof ToolInputError && error.message === "Choose a removable installed plugin");
  },
);

test.each(["preview", "confirmed"] as const)("an unknown %s failure propagates unchanged", async phase => {
  const failure = new Error("unexpected lifecycle fault");
  const { host, uninstalled } = hostWith(phase === "preview"
    ? { previewAgentPluginUninstall: async () => { throw failure; } }
    : { uninstallAgentPlugin: async () => { throw failure; } });
  await assert.rejects(runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" }),
    error => error === failure);
  assert.deepEqual(uninstalled, []);
});

test("describes the prepared revision using the signed-in principal's locale before the confirmed write", async () => {
  const describeApproval = vi.fn<AgentPluginUninstallHost["describeApproval"]>(() => ({
    toolId: "acme_uninstall", errorCode: "CONFIRM", title: "Supprimer Notes", details: [], confirmLabel: "Supprimer",
  }));
  const seen: unknown[] = [];
  const { host, uninstalled } = hostWith({ describeApproval,
    approvalToolHandler: ({ prepare, describe, run }) => async (approvedCtx, options = {}) => {
      const prepared = await prepare({ ctx: approvedCtx }, options);
      seen.push(await describe({ ctx: approvedCtx, prepared }));
      return run({ ctx: approvedCtx, prepared, choice: "delete-memory" }, options);
    },
    uninstallAgentPlugin: async (request, options) => {
      seen.push({ request, options });
      return { pluginId: request.pluginId, removedDigests: ["d1"] };
    },
  });
  const locale = vi.fn<AgentPluginUninstallToolDeps["preferences"]["locale"]>(async () => "fr");
  const deps = depsWith(host, { preferences: { locale } });
  await runAgentPluginUninstall({ routeDeps: deps, surfaces: {} as never, ctx, pluginId: "notes" });
  assert.deepEqual(locale.mock.calls, [[{ workspaceId: "ws-1", principalId: "owner" }]]);
  assert.deepEqual(describeApproval.mock.calls, [[{ preview }, { locale: "fr" }]]);
  assert.deepEqual(seen, [
    { toolId: "acme_uninstall", errorCode: "CONFIRM", title: "Supprimer Notes", details: [], confirmLabel: "Supprimer" },
    { request: { layout: deps.agentPluginLayout, workspaceId: "ws-1", pluginId: "notes" },
      options: { confirmedPreview: preview, deleteMemory: true } },
  ]);
  assert.deepEqual(uninstalled, []);
});

test.each(["declined", "expired", "abandoned"] as const)("an approval %s returns the host's cancellation result without deleting", async reason => {
  const notConfirmedResult = vi.fn<AgentPluginUninstallHost["notConfirmedResult"]>(() => ({ cancelled: true, note: "The host closed this request." }));
  const { host, uninstalled } = hostWith({ notConfirmedResult,
    approvalToolHandler: (_required, options) => async () => {
      assert.equal(options.flag, "uninstalled");
      assert.ok(options.declined);
      return options.declined({ reason });
    },
  });
  assert.deepEqual(await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never, ctx, pluginId: "notes" }), {
    uninstalled: false, pluginId: "notes", restartRequired: false, cancelled: true, note: "The host closed this request.",
  });
  assert.deepEqual(notConfirmedResult.mock.calls, [[{ confirmed: false, reason }]]);
  assert.deepEqual(uninstalled, []);
});

test("an abort between preview and approval abandons the uninstall without calling its write port", async () => {
  const abort = new AbortController();
  const notConfirmedResult = vi.fn<AgentPluginUninstallHost["notConfirmedResult"]>(() => ({ cancelled: true, reason: "abandoned", note: "Run ended" }));
  const { host, uninstalled } = hostWith({ notConfirmedResult,
    approvalToolHandler: ({ prepare, run }) => async (approvedCtx, options = {}) => {
      const prepared = await prepare({ ctx: approvedCtx }, options);
      abort.abort();
      return run({ ctx: approvedCtx, prepared }, options);
    },
  });
  assert.deepEqual(await runAgentPluginUninstall({ routeDeps: depsWith(host), surfaces: {} as never,
    ctx: { ...ctx, signal: abort.signal }, pluginId: "notes" }), {
    uninstalled: false, cancelled: true, reason: "abandoned", note: "Run ended",
  });
  assert.deepEqual(notConfirmedResult.mock.calls, [[{ confirmed: false, reason: "abandoned" }]]);
  assert.deepEqual(uninstalled, []);
});
