import { arg, defineTool, type AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import type { AgentToolSideEffect } from "@jini-ai/core";

/**
 * @file Agent-tool catalog for the media-import domain — closes the "the assistant is holding a URL
 * to an image and cannot save it" gap, found live 2026-09-06.
 *
 * The incident, in the assistant's own words after generating a real 2048x1152 PNG through an
 * external MCP server and being handed a CloudFront URL for it: "`media_upload_asset` needs base64
 * bytes I'm holding, `media_promote_chat_attachment` needs a chat attachment, and there is no
 * import-by-URL tool." The catalog could accept raw base64, and it could promote something a human
 * had already attached to a chat. Nothing accepted a URL — so a human had to bridge it by hand,
 * fetching the bytes in a browser and POSTing them to the admin API.
 *
 * URL and local-file imports share this domain. This is not a general
 * "fetch a URL" primitive (`custom_credential_make_request` is the tool for talking to an API), it
 * is specifically "the bytes at this URL are an image or video, put them in the media library"
 * (the host fetch-image module's `IMPORTABLE_CONTENT_TYPES`, 2026-09-07: widened from images-only to match
 * `uploadMedia`'s own accepted set, video/mp4 and video/webm included).
 *
 * A new domain rather than a 5th entry on `media`'s catalog, for the same reason
 * the media-generation domain is one: `media`'s 4-tool catalog is `@jini-ai/cms`-owned (shared across
 * every host of that package, with its own "wire the ENTIRE catalog" tripwire test on both sides),
 * while this tool's pipeline — the host's SSRF-guarded HTTP client, built by the host's own
 * composition root from the host's own egress policy — is host-specific glue. Same category
 * `custom-credentials`/`site-inspection`/`site-evidence`/`media-generation` already established.
 *
 * `media.upload`-gated — the same permission `media_upload_asset` and `media_generate_asset` use,
 * not a new one. What this tool durably DOES is create exactly the kind of row a human upload
 * creates; only the byte source differs. Reusing the existing permission also means no seed or role
 * change is needed for an existing grant to cover it.
 *
 * Architectural role: media-import domain declaration. Uses the host's injected fs-files root ids so
 * local imports cannot invent a wider root vocabulary; the host binds the catalog through
 * {@link buildMediaImportAgentToolCatalog}.
 */

/** Shared catalog contract with this domain's side-effect vocabulary. */
export type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

/** Required args for {@link buildMediaImportAgentToolCatalog}. */
export interface MediaImportAgentToolCatalogArgs {
  /** The host file browser's root ids (`fs_list_files`' own `root` vocabulary). */
  fsRootIds: readonly string[];
  /** Owner-controlled recovery for a path outside the file browser's roots; never set roots from a tool. */
  fsFolderReadRecovery: string;
  /** The host's read tool id for one media asset, named in the import result's description. */
  mediaAssetReadToolId: string;
}

// Why-comment — a description is evidence about the picture, so the tool text forbids passing the generation prompt as if it were one.
const MEDIA_DESCRIPTION_INPUT_HELP =
  "Optional. A short factual description of what the picture shows, saved so the library can be searched and the picture found again. Describe only what is visible; never the generation prompt or a guess about its origin.";

const localImportSchema = ({ fsRootIds, fsFolderReadRecovery }: Omit<MediaImportAgentToolCatalogArgs, "mediaAssetReadToolId">) => ({
  type: "object",
  additionalProperties: false,
  required: ["root", "path"],
  properties: {
    root: {
      type: "string",
      enum: fsRootIds,
      description: "Use site for files in this site, or custom for the folder the owner picked with the chat composer folder button. The picked folder may be outside the site and is readable through these tools. repo and unpicked folders are refused.",
    },
    path: {
      type: "string",
      description: "File path relative to that root, as found with fs_list_files. For custom, absolute or ~/ paths inside the picked folder are also accepted. Escapes, denied filenames and secrets folders are refused. " + fsFolderReadRecovery,
    },
    title: { type: "string", description: "Optional media title; defaults to the file's name without its extension." },
    alt: { type: "string", description: "Optional accessibility alt text." },
    caption: { type: "string", description: "Optional display caption." },
    description: { type: "string", description: MEDIA_DESCRIPTION_INPUT_HELP },
  },
}) as const;

const IMPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["url"],
  properties: {
    url: {
      type: "string",
      description:
        "The absolute https URL of the image or video to import, including the scheme — for example " +
        "'https://cdn.example.com/generated/fox.png'. The server fetches it; you do not need to " +
        "download it yourself or hold its bytes. http, data:, file: and relative URLs are rejected, " +
        "as are URLs that resolve to a private, loopback, link-local or cloud-metadata address. " +
        "Signed or time-limited vendor URLs expire fast — import promptly rather than saving the URL for later.",
    },
    filename: {
      type: "string",
      aliases: ["title"],
      description:
        "Optional. A name for the asset, used to derive its title in the media library. Defaults to " +
        "the last path segment of the URL, which is often a meaningless hash — pass something " +
        "descriptive when you know what the file is. The file extension is always set from the " +
        "asset's real format and cannot be overridden here.",
    },
    alt: { type: "string", description: "Optional accessibility alt text for the imported asset." },
    caption: { type: "string", description: "Optional display caption for the imported asset." },
    description: { type: "string", description: MEDIA_DESCRIPTION_INPUT_HELP },
    credit: { type: "string", description: "Optional attribution/credit line for the imported asset — e.g. the vendor, photographer, or videographer it came from." },
  },
} as const;

/**
 * This domain's fixed agent-tool catalog, bound to the host's fs-files roots and recovery text.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 */
export function buildMediaImportAgentToolCatalog(
  { fsRootIds, fsFolderReadRecovery, mediaAssetReadToolId }: MediaImportAgentToolCatalogArgs,
  _optional: Record<string, never> = {},
): AgentToolDefinition[] {
  const LOCAL_IMPORT_SCHEMA = localImportSchema({ fsRootIds, fsFolderReadRecovery });
  const [root] = fsRootIds;
  return [
    defineTool({
      name: "media_replace_file",
      purpose: "Replace the file behind an existing media asset.",
      description: `Replace the file behind an existing media asset.
Use when: You need a different image or clip at the same asset id and slug.
Don't use when: You want to edit alt text, captions, or credits. Use media_update_metadata. To create a separate asset, use the import tools.
Arguments: Find the asset id and send either an HTTPS URL or an approved folder and relative path.
Returns: Read media for the original id and slug, new version and checksum, and public URL.
Side effects: Replaces the file and refreshes its generated copies while preserving metadata and references.
Fails when: The asset is in the Trash, the source is unsafe or unavailable, the format or size is unsupported, another edit intervenes, or you lack permission.`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: "media.update" },
      inputExample: { mediaId: "example-media", url: "https://cdn.example.com/replacement.png" },
      usageNotes: "Use an existing media ID and the actual source URL, or use root and path instead of url for a local file.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["mediaId"],
        properties: {
          mediaId: arg.string({ description: "The existing media asset id from media_list_assets." }, { minLength: 1 }),
          url: IMPORT_SCHEMA.properties.url,
          root: LOCAL_IMPORT_SCHEMA.properties.root,
          path: LOCAL_IMPORT_SCHEMA.properties.path,
        },
        oneOf: [{ required: ["url"], not: { anyOf: [{ required: ["root"] }, { required: ["path"] }] } },
          { required: ["root", "path"], not: { required: ["url"] } }],
      },
    }),
    defineTool({
      name: "media_import_local_file",
      ...(root === undefined ? {} : { inputExample: { root, path: "images/banner.png" } }),
      purpose: "Import an image or video from an approved local folder.",
      description: `Import an image or video from an approved local folder.
Use when: You have a photo, logo, or video in the site folder or a folder selected by the user.
Don't use when: You have an HTTPS link. Use media_import_from_url.
Arguments: Find the file with fs_list_files and pass the same folder and relative path.
${fsFolderReadRecovery.replace(/^/gm, "> ").trim()}
Returns: Read media for the new id, title, version, checksum, and public URL. Local imports have no source URL.
Side effects: Adds a library asset and reuses stored data when the same bytes already exist. It cleans SVGs before saving them.
Fails when: A path is outside the allowed folders, the file is protected, the format is unsupported, the configured size limit is exceeded, or you lack permission. SVG fonts are refused.`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: "media.upload" },
      inputSchema: LOCAL_IMPORT_SCHEMA,
    }),
    defineTool({
      name: "media_import_from_url",
      inputExample: { url: "https://cdn.example.com/banner.png" },
      purpose: "Import an image or video from an HTTPS link.",
      description: `Import an image or video from an HTTPS link.
Use when: You have a link to an existing photo or clip on a site, file host, or image service and want it in the media library.
Don't use when: You want to import an approved local file, save an attached file, or upload bytes you already have. Use media_import_local_file, media_promote_chat_attachment, or media_upload_asset.
Arguments: Pass the complete HTTPS URL. The tool fetches the file and checks its actual format.
Returns: Read media for the new id and publicUrl when available, like ${mediaAssetReadToolId}. You can use the id to edit asset details.
Side effects: Adds an asset to the media library and reuses identical stored bytes. SVGs are cleaned before storage.
Fails when: The request times out, the URL is unsafe or returns an unsupported file, or the file exceeds its size limit. For an expired download link returning 403 or 404, request a fresh link.`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: "media.upload" },
      inputSchema: IMPORT_SCHEMA,
    }),
  ];
}
