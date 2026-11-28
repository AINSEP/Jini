// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { AdminExternalMcpServer } from "@jini-ai/core/contracts/site/cms-external-mcp";
import { parseArgs } from "../../../federation/hosted/store-input.js";
import { useExternalMcp } from "../hooks/use-external-mcp.hooks.js";

afterEach(cleanup);

test("BUG J-B46: disabling a saved stdio server preserves its empty argv entry", async () => {
  let stored: AdminExternalMcpServer = {
    serverId: "saved", version: 7, label: "Saved", transport: "stdio", authMode: "none", enabled: true, command: "server", url: null,
    args: ["--label", "", "tail"], allowedToolNames: [], writeAllowedToolNames: [],
    writeGrantsUpdatedByPrincipalId: null, writeGrantsUpdatedAt: null, envNames: [],
    oauth: { providerId: null, grant: null, clientId: null, scopes: [], status: "none", expiresAt: null, tokenEnvName: null, hasStoredToken: false },
  };
  const deps: Parameters<typeof useExternalMcp>[0]["deps"] = {
    port: {
      listExternalMcpServers: async () => ({ servers: [stored] }),
      saveExternalMcpServer: async ({ serverId, body }) => {
        if (serverId !== "saved" || body.expectedVersion !== 7) throw new Error("wrong save target");
        stored = { ...stored, enabled: body.enabled, args: parseArgs({ raw: body.args }), version: 8 };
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
  await act(async () => { await port.updateSource("saved", { enabled: false }); });

  const { servers: [saved] } = await deps.port.listExternalMcpServers();
  expect(saved).toMatchObject({ serverId: "saved", version: 8, enabled: false, args: ["--label", "", "tail"] });
});
