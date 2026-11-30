import { createHash } from "node:crypto";
import { vi, type Mock } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { uploadMedia } from "../media-service.js";
import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo } from "../repo.memory.js";
import { InMemoryVersionedMediaRepo } from "../versioned-repo.js";
import { InMemoryBlobStore } from "../blob-store.memory.js";
import { bindMediaGenerationTools } from "../site-generation/tool-registrations.js";
import { bindMediaImportTools, type MediaImportToolDeps } from "../site-import/bindings.js";
import { InMemoryMediaContentTypeStore } from "../site/content-type-store.js";
import { createConvertingUploader, createConvertingStagedUploader, type VideoImportOptions } from "../site/import-video-conversion.js";
import { replaceMediaFile } from "../replace-media-file.js";
import { sniffContentType } from "../content-type-sniffer.js";
import type { AutomaticImageDescriptionPort } from "../automatic-description.js";
import type { MediaToolDeps } from "../tool-registrations.js";

type GenerationBindings = ReturnType<typeof bindMediaGenerationTools>;
type DescriptionPathDeps = Parameters<GenerationBindings["buildMediaGenerationRegistrations"]>[0]
  & MediaImportToolDeps & Pick<MediaToolDeps, "mediaRepo">
  & { imageDescription: AutomaticImageDescriptionPort };

export interface DescriptionPathFixture {
  deps: DescriptionPathDeps;
  describe: Mock<AutomaticImageDescriptionPort["describe"]>;
  context(input: unknown): ToolExecutionContext;
  resolvePublicUrls: Parameters<GenerationBindings["buildMediaGenerationRegistrations"]>[1]["resolvePublicUrls"];
}

export const IMAGE_BYTES = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));

export function descriptionPathFixture(): DescriptionPathFixture {
  let next = 0;
  const describe = vi.fn<AutomaticImageDescriptionPort["describe"]>(async () => ({ description: "A white square." }));
  const authorize: AutomaticImageDescriptionPort["authorize"] = async () => ({ allowed: true, reason: "granted" });
  const deps: DescriptionPathDeps = { workspaceId: "site", authorize, createHash, clock: { nowMs: () => 0 }, idGen: { newId: () => `row-${++next}` },
    mediaRepo: new InMemoryVersionedMediaRepo({}), assetBlobRepo: new InMemoryAssetBlobRepo({}), assetRenditionRepo: new InMemoryAssetRenditionRepo({}),
    blobStore: new InMemoryBlobStore(), imageDescription: { describe, authorize }, mediaProviderRegistry: {},
    mediaContentTypeStore: new InMemoryMediaContentTypeStore(), siteBinding: { dir: "/site" },
    siteAssistantSecretSealer: { seal: async () => { throw new Error("Unexpected seal"); }, open: async () => "key" },
    mediaProviderCredentialRepo: { listByWorkspaceId: async () => [], upsert: async () => {}, deleteByProviderIds: async () => {}, replaceWorkspace: async () => [] },
    mediaImportHttpClient: { send: async () => { throw new Error("No network in this test"); } },
    mediaGenerationHttpClient: { send: async () => { throw new Error("No network in this test"); } },
  };
  const context = (input: unknown): ToolExecutionContext => ({ input, executionId: "execution", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal });
  const resolvePublicUrls = async () => new Map<string, string | null>();
  return { deps, describe, context, resolvePublicUrls };
}

export function generationBinding(): GenerationBindings {
  return bindMediaGenerationTools({
    imageModelIds: ["plugin-model"], defaultModelId: "plugin-model", mediaAssetReadToolId: "read_asset",
    imageModelIdsFrom: () => ["plugin-model"], findModel: () => ({ provider: "plugin" }),
    uploadMedia, uploadCaps: { maxUploadBytes: 1024 }, credentialBindings: {
      vaultPolicy: { ownerKey: "media", legacyIds: {}, parseMeta: () => { throw new Error("Unexpected vault metadata"); } },
      storageMessage: "Credential storage unavailable", createVault: () => { throw new Error("Unexpected vault access"); },
    },
    getMediaProviderCredentials: async () => ({}), resolveMediaProviderCredential: async () => null,
    resolveProviderCredentialsFromEnv: () => ({ apiKey: "test-key" }), readEnvironment: () => ({}), envVars: {}, aliases: {},
    buildNoCredentialError: () => ({ message: "Configure the image plugin" }),
    issueCredentialSetup: () => { throw new Error("Unexpected credential setup"); },
    defaultGenerateMedia: async () => ({ bytes: IMAGE_BYTES, providerId: "actual-plugin", usedStubFallback: false }),
  });
}

class TestEgressRefusedError extends Error {
  readonly callerSafeMessage: string;
  constructor({ message }: { message: string }, { callerSafeMessage }: { callerSafeMessage: string }) { super(message); this.callerSafeMessage = callerSafeMessage; }
}

export function importBinding(): ReturnType<typeof bindMediaImportTools<VideoImportOptions>> {
  return bindMediaImportTools<VideoImportOptions>({
    fsRootIds: ["site"], recoveryText: "Pick a folder", mediaAssetReadToolId: "read_asset",
    resolveSiteFileRequest: ({ routeDeps, relativePath }) => ({ rootPath: routeDeps.siteBinding.dir, relativePath }),
    openFsFileForRead: async () => IMAGE_BYTES,
    withLocalStream: async () => { throw new Error("Unexpected stream"); }, withStagedFile: async () => { throw new Error("Unexpected staging"); },
    uploadLimitForFile: () => 1024, uploadCaps: { maxUploadBytes: 1024 },
    fetchImage: async () => ({ bytes: IMAGE_BYTES, contentType: "image/png", url: new URL("https://images.example/final.png") }),
    validateImageBytes: ({ bytes }) => sniffContentType({ bytes }), createConvertingUploader, createConvertingStagedUploader, replaceMediaFile,
    EgressRefusedError: TestEgressRefusedError, isPathRefusal: () => false, logEgressRefusal: () => {},
  });
}
