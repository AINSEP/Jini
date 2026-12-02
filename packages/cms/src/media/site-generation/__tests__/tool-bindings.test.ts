import { expect, test, vi } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { bindMediaGenerationTools } from "../tool-registrations.js";

function fixture() {
  const saved = vi.fn(async (): Promise<{ apiKey: string; baseUrl: string | null; model: string | null } | null> => ({ apiKey: "saved", baseUrl: null, model: null }));
  const env = vi.fn(() => ({ apiKey: "env" }));
  const generate = vi.fn(async () => ({ bytes: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), providerId: "provider", usedStubFallback: false }));
  const input: Parameters<typeof bindMediaGenerationTools>[0] = {
    imageModelIds: ["metadata"], imageModelIdsFrom: () => ["live"], defaultModelId: "live", mediaAssetReadToolId: "content_read.media_asset",
    findModel: () => ({ provider: "provider" }), defaultGenerateMedia: generate,
    uploadMedia: vi.fn(async () => ({ media: { id: "asset", slug: "asset", source: { sha256: "hash" }, status: "active", version: 1 } })) as never,
    uploadCaps: { maxUploadBytes: 1024 }, credentialBindings: {} as never,
    getMediaProviderCredentials: vi.fn(async () => ({})), resolveMediaProviderCredential: saved,
    resolveProviderCredentialsFromEnv: env, readEnvironment: () => ({ KEY: "env" }), envVars: {}, aliases: {},
    missingCredential: vi.fn(() => ({ generated: false as const, message: "Host credential setup required",
      credentialSetup: { setupToolId: "host_connect", remedyToolId: "host_connect", prefill: { provider: "provider", flow: "host" }, hint: "Connect through the host." } })),
  };
  const binding = bindMediaGenerationTools(input);
  const deps = { workspaceId: "site", authorize: async () => ({ allowed: true, reason: "grant" }), mediaProviderRegistry: {},
    mediaContentTypeStore: { set: vi.fn() } } as unknown as Parameters<typeof binding.buildMediaGenerationRegistrations>[0];
  const resolvePublicUrls = vi.fn(async () => new Map([["asset", "/m/asset/"]]));
  const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "human" }, run: { id: "run" }, signal: new AbortController().signal, input: { prompt: "Picture", model: "live" } };
  return { binding, input, deps, resolvePublicUrls, ctx, saved, env, generate };
}

test("direct and contributor builds select the live catalog or the injected metadata fallback", () => {
  const f = fixture();
  expect(f.binding.buildMediaGenerationRegistrations(f.deps, f)[0]!.descriptor.inputSchema).toMatchObject({ properties: { model: { enum: ["live"] } } });
  expect(f.binding.contributeMediaGenerationTools(f).build(f.deps, {})[0]!.descriptor.inputSchema).toMatchObject({ properties: { model: { enum: ["live"] } } });
  expect(f.binding.buildMediaGenerationRegistrations({ ...f.deps, mediaProviderRegistry: undefined }, f)[0]!.descriptor.inputSchema).toMatchObject({ properties: { model: { enum: ["metadata"] } } });
});

test("saved keys win over environment keys and broken saved keys never fall back", async () => {
  const f = fixture();
  const [tool] = f.binding.buildMediaGenerationRegistrations(f.deps, f);
  await tool!.handler(f.ctx);
  expect(f.generate).toHaveBeenCalledWith(expect.objectContaining({ credentials: { apiKey: "saved" } }), { signal: f.ctx.signal });
  expect(f.env).not.toHaveBeenCalled();
  const broken = new Error("broken saved key");
  f.saved.mockRejectedValue(broken);
  await expect(tool!.handler(f.ctx)).rejects.toBe(broken);
  expect(f.env).not.toHaveBeenCalled();
  expect(f.generate).toHaveBeenCalledTimes(1);
});

test("missing keys refuse generation unless the caller opts into a placeholder", async () => {
  const f = fixture();
  f.saved.mockResolvedValue(null as never);
  f.env.mockReturnValue({} as never);
  const [tool] = f.binding.buildMediaGenerationRegistrations(f.deps, f);
  const missingCredential = vi.mocked(f.input.missingCredential);
  const unavailable = { generated: false as const, message: "Host says connect", credentialSetup: { setupToolId: "host_connect", prefill: { provider: "provider" }, hint: "Use host setup." } };
  missingCredential.mockReturnValue(unavailable);
  expect(await tool!.handler(f.ctx)).toBe(unavailable);
  expect(missingCredential.mock.calls).toEqual([[{ providerId: "provider", registry: f.deps.mediaProviderRegistry }, {}]]);
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.input.uploadMedia).not.toHaveBeenCalled();
  await tool!.handler({ ...f.ctx, input: { ...f.ctx.input as object, allowStubFallback: true } });
  expect(f.generate).toHaveBeenCalledWith(expect.objectContaining({ credentials: {}, options: expect.objectContaining({ allowStubFallback: true }) }), { signal: f.ctx.signal });
  expect(missingCredential).toHaveBeenCalledTimes(1);
});

test("contributor builds preserve the complete host credential response", async () => {
  const f = fixture();
  f.saved.mockResolvedValue(null);
  f.env.mockReturnValue({} as never);
  const missingCredential = vi.mocked(f.input.missingCredential);
  const unavailable = { generated: false as const, message: "Use the host connection flow",
    credentialSetup: { setupToolId: "host_connect", remedyToolId: "host_connect", prefill: { vendor: "provider", action: "connect" }, hint: "Connect in the host." } };
  missingCredential.mockReturnValue(unavailable);
  const [tool] = f.binding.contributeMediaGenerationTools(f).build(f.deps, {});
  expect(await tool!.handler(f.ctx)).toBe(unavailable);
  expect(missingCredential.mock.calls).toEqual([[{ providerId: "provider", registry: f.deps.mediaProviderRegistry }, {}]]);
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.input.uploadMedia).not.toHaveBeenCalled();
});

test("an omitted model reads saved selections through the bound credential repo, and env keys come from the host env or the process environment", async () => {
  for (const hostEnv of [{ HOST_KEY: "1" }, undefined]) {
    const f = fixture();
    const getMediaProviderCredentials = vi.fn(async () => ({}));
    const readEnvironment = vi.fn(() => ({ PROCESS_KEY: "1" }));
    const binding = bindMediaGenerationTools({ ...f.input, getMediaProviderCredentials, readEnvironment });
    f.saved.mockResolvedValue(null as never);
    const repo = { marker: "credential-repo" };
    const deps = { ...f.deps, mediaProviderCredentialRepo: repo, ...(hostEnv ? { env: hostEnv } : {}) } as unknown as typeof f.deps;
    const [tool] = binding.buildMediaGenerationRegistrations(deps, f);
    await tool!.handler({ ...f.ctx, input: { prompt: "Picture" } });
    expect(getMediaProviderCredentials.mock.calls).toEqual([[{ deps: { repo }, workspaceId: "site" }]]);
    expect(f.env).toHaveBeenCalledWith({ providerId: "provider", env: hostEnv ?? { PROCESS_KEY: "1" } }, { envVars: {}, aliases: {} });
    if (hostEnv) expect(readEnvironment).not.toHaveBeenCalled();
    else expect(readEnvironment).toHaveBeenCalled();
    expect(f.generate).toHaveBeenCalledWith(expect.objectContaining({ credentials: { apiKey: "env" } }), { signal: f.ctx.signal });
  }
});

test("a saved key with a custom base URL dispatches with that base URL", async () => {
  const f = fixture();
  f.saved.mockResolvedValue({ apiKey: "saved", baseUrl: "https://gateway.example/v1", model: null });
  const [tool] = f.binding.buildMediaGenerationRegistrations(f.deps, f);
  await tool!.handler(f.ctx);
  expect(f.generate).toHaveBeenCalledWith(expect.objectContaining({ credentials: { apiKey: "saved", baseUrl: "https://gateway.example/v1" } }), { signal: f.ctx.signal });
});
