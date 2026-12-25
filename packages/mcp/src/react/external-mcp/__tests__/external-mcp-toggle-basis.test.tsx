// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { AdminExternalMcpServer } from "@jini-ai/core/contracts/site/cms-external-mcp";
import { useExternalMcp } from "../hooks/use-external-mcp.hooks.js";

afterEach(cleanup);

test("switching a server off keeps a command changed elsewhere since the list was loaded", async () => {
  let stored: AdminExternalMcpServer = {
    serverId: "saved", version: 7, label: "Saved", transport: "stdio", authMode: "none", enabled: true, command: "old-command", url: null,
    args: [], allowedToolNames: [], writeAllowedToolNames: [],
    writeGrantsUpdatedByPrincipalId: null, writeGrantsUpdatedAt: null, envNames: [],
    oauth: { providerId: null, grant: null, clientId: null, scopes: [], status: "none", expiresAt: null, tokenEnvName: null, hasStoredToken: false },
  };
  const deps: Parameters<typeof useExternalMcp>[0]["deps"] = {
    port: {
      listExternalMcpServers: async () => ({ servers: [stored] }),
      saveExternalMcpServer: async ({ body }) => {
        if (body.expectedVersion !== stored.version) throw new Error("stale");
        stored = { ...stored, enabled: body.enabled, command: body.command ?? null, version: stored.version + 1 };
        return { server: stored };
      },
      deleteExternalMcpServer: vi.fn(), probeExternalMcpServer: vi.fn(),
    },
    credentialText: ({ id }) => id, formatCredentialHint: () => "", formatCredentialHints: () => "",
    translateCredentialMessage: ({ message }) => message, credentialDraftError: () => null,
    describeApiError: ({ e }) => String(e), VERSION_CONFLICT_MESSAGE: "Conflict", isVersionConflict: () => false,
    translate: ({ key }) => key, now: () => 0,
    mergeSourceUpdate: ({ previous, patch }) => ({ fields: { ...previous?.fields, ...patch.fields }, enabled: patch.enabled ?? true }),
    resolveExternalMcpEffectiveAuthMode: fields => fields.authMode || "none",
    resolveExternalMcpEffectiveTransport: fields => fields.transport || "stdio",
    validateExternalMcpOAuthIdentity: () => null,
  };
  const { result } = renderHook(() => useExternalMcp({ deps, hooks: { useAdminLocaleHook: () => "en", useSerialWrites: () => ({ run: ({ task }) => task() }) } }));
  const port = result.current.dependencies.port;
  await port.fetchSources();
  stored = { ...stored, command: "new-command", version: 8 };
  await act(async () => { await port.updateSource("saved", { enabled: false }); });

  expect(stored).toMatchObject({ enabled: false, command: "new-command", version: 9 });
});
