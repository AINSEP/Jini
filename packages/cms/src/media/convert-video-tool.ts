/**
 * @file The `media_convert_video` agent tool: converts one stored video into a web-safe MP4 copy.
 *
 * Registered only when a host injects a {@link MediaTranscoderPort} (see
 * `tool-registrations.ts`'s `videoConversion` option), so a host with no transcoder never shows the
 * assistant a tool it cannot run. The conversion is costly (minutes of CPU) and adds a library
 * item, so the entry declares approval metadata: the owner confirms each call directly.
 */
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { Clock, IdGenerator } from "@jini-ai/core/primitives";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString } from "@jini-ai/core/registration-kit";
import type { AgentToolDefinition, AgentToolSideEffect, ToolRegistration } from "@jini-ai/core";
import { defineTool } from "@jini-ai/core/tool-description";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core/tool-permissions";
import type { AssetBlobRepoPort, AssetRenditionRepoPort, BlobStorePort, MediaRepoPort } from "./ports.js";
import { VIDEO_CONVERSION_MESSAGES, VideoConversionError, convertMediaVideo, type DerivedMediaLinkPort } from "./video-transcode.js";
import type { MediaTranscoderPort } from "@jini-ai/core/contracts/site/cms-media";
import { toolMetadata } from "@jini-ai/core/tool-metadata/media-video-conversion";

export const CONVERT_VIDEO_TOOL_ID = "media_convert_video";

export const convertVideoToolDefinition: AgentToolDefinition = defineTool({
  name: CONVERT_VIDEO_TOOL_ID,
  purpose: "Make a browser-playable MP4 copy of a saved video.",
  description: `Make a browser-playable MP4 copy of a saved video.
Use when: A clip such as a phone’s MOV file will not play on your site and needs a web version.
Don't use when: You want to inspect what a clip shows. Use media_view_video.
Arguments: Get the original video’s asset id from media_list_assets.
Returns: Read converted, originalId, convertedId, and media for the outcome and new library item.
Side effects: Creates a separate MP4 copy titled with (web). The site may ask the user to approve this. If the user has not decided yet, don't call it: it can run immediately. It uses H.264 video and AAC sound, up to 1920 pixels wide. The original is kept unchanged.
Fails when: The asset is unavailable or not a video, the file cannot be converted within the size limits, or the conversion is declined. Conversion can take several minutes.`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: "media.upload" },
  inputExample: { mediaId: "example-video" },
  usageNotes: "Use a video asset ID from media_list_assets.",
  metadata: toolMetadata.media_convert_video,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["mediaId"],
    properties: { mediaId: { type: "string", minLength: 1, description: "Id of the video to convert (from media_list_assets)." } },
  },
});

const CATALOG = indexCatalogById({ catalog: [convertVideoToolDefinition] });
// -> convertMediaVideo: blob/media/rendition writes plus a provenance link; never a delete.
const DERIVED_RISK: ReadonlyMap<string, AgentToolSideEffect> = new Map([[CONVERT_VIDEO_TOOL_ID, "mutates-durable-state"]]);

/** Host-provided conversion capability; its presence is what turns the tool on. */
export interface VideoConversionToolOptions {
  transcoder: MediaTranscoderPort;
  linkDerivedMedia: DerivedMediaLinkPort;
  randomHex?: ((required: { bytes: number }) => string) | undefined;
  maxInputBytes?: number | undefined;
  maxOutputBytes?: number | undefined;
}
export interface ConvertVideoToolDeps extends VideoConversionToolOptions {
  createHash: import("./media-service.js").UploadMediaDeps["createHash"];
  authorize: AuthorizeFn;
  workspaceId: string;
  clock: Clock;
  idGen: IdGenerator;
  mediaRepo: MediaRepoPort;
  assetBlobRepo: AssetBlobRepoPort;
  assetRenditionRepo: AssetRenditionRepoPort;
  blobStore: BlobStorePort;
}

/**
 * Builds the `media_convert_video` registration. Expected refusals (not a video, too large, no
 * ffmpeg, ...) come back as `{ converted: false, error }` in plain words with an `ERR-` id so the
 * assistant can relay them; a cancellation and unexpected errors are thrown.
 * @complexity O(1) to build; each call is O(video bytes).
 */
export function buildConvertVideoRegistrations(deps: ConvertVideoToolDeps, _optional: Record<string, never> = {}): ToolRegistration[] {
  const conversionDeps = {
    createHash: deps.createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo,
    renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore, transcoder: deps.transcoder,
    linkDerivedMedia: deps.linkDerivedMedia, randomHex: deps.randomHex,
  };
  return buildDomainRegistrations({
    domain: "media",
    catalogModule: "media/convert-video-tool.ts",
    catalog: CATALOG,
    derivedRisk: DERIVED_RISK,
    handlers: {
      [CONVERT_VIDEO_TOOL_ID]: async (ctx) => {
        const mediaId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "mediaId" });
        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "media.upload" }, { entityType: "media", entityId: mediaId });
        try {
          const { originalId, convertedId, media } = await convertMediaVideo(
            { deps: conversionDeps, input: { workspaceId: deps.workspaceId, mediaId, createdByPrincipal: ctx.principal.id } },
            { signal: ctx.signal, maxInputBytes: deps.maxInputBytes, maxOutputBytes: deps.maxOutputBytes });
          return { converted: true, originalId, convertedId, media: { id: media.id, title: media.title, slug: media.slug, status: media.status } };
        } catch (error) {
          if (!(error instanceof VideoConversionError) || error.reason === "canceled") throw error;
          return { converted: false, error: { reason: error.reason, errorId: error.errorId, message: `${VIDEO_CONVERSION_MESSAGES[error.reason]} (${error.errorId})` } };
        }
      },
    },
  });
}
