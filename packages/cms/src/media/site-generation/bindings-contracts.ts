import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { HttpClientPort } from "@jini-ai/core/primitives";
import type { ImageCodecPort } from "@jini-ai/core/contracts/site/cms-media";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { GeneratedImageBytes, ImageGenerationCredential } from "@jini-ai/core/contracts/site/media-tool-ports";
import type { UploadMediaDeps } from "../media-service.js";
import type { MediaProviderCredentialRepoPort } from "../site/provider-credential-contracts.js";
import type { MediaProviderCredentialResolveDeps } from "../site/provider-credential-store.js";
import type { MediaContentTypeStorePort } from "../site/content-type-store.js";
import type { MediaPublicUrlDeps } from "../site/contracts.js";

/** Host ports for the media-generation binding; provider implementations stay injected. */
export interface MediaGenerationHostToolDeps<TRegistry extends object> extends Omit<UploadMediaDeps, "blobRepo" | "renditionRepo">, MediaPublicUrlDeps {
  tracker?: Tracker;
  /** Optional best-effort inline preview, using the same codec as media imports. */
  imageCodec?: ImageCodecPort;
  authorize: AuthorizeFn;
  /** Host-bound guard applies equally to vendor requests and provider-returned asset downloads. */
  mediaGenerationHttpClient: HttpClientPort;
  /** Built-in + plugin-contributed vendors, built ONCE at composition (`media-provider-registry.ts`'s
   *  `loadMediaProviderRegistry`). The tool's `model` enum, validation and dispatch all read it, so a
   *  plugin vendor is advertised, accepted and routed with no other change. */
  mediaProviderRegistry: TRegistry | undefined;
  workspaceId: string;
  /** Host switch for assistant generation. Defaults to true. */
  mediaGenerationEnabled?: boolean;
  assetBlobRepo: UploadMediaDeps["blobRepo"];
  assetRenditionRepo: UploadMediaDeps["renditionRepo"];
  mediaContentTypeStore: MediaContentTypeStorePort;
  mediaProviderCredentialRepo: MediaProviderCredentialRepoPort;
  /** Same field name `RouteDeps` (and `CustomCredentialsToolDeps`) already uses for this shared
   *  sealer instance — see `provider-credential-store.ts`'s own header for why this store seals
   *  with no `aad`, the one respect in which its usage here differs from `custom-credentials`'s. */
  siteAssistantSecretSealer: MediaProviderCredentialResolveDeps["sealer"];
  /**
   * The testability seam for the one real external I/O this domain performs (the 5a1 pre-check this
   * skill's workflow requires before writing the handler): a paid, non-deterministic third-party
   * call has no business running inside a unit test. Defaults to a thin wrapper over
   * `@jini-ai/integrations/media-providers`'s real `createMediaDispatchEngine` — see
   * `bindMediaGenerationTools`'s injected `defaultGenerateMedia` — so production wiring supplies nothing extra; a test overrides
   * this with a fake that returns fixed bytes with no network access at all. `options.providerId`
   * (resolved from the selected `model` — see `agent-tools.ts`'s `IMAGE_MODEL_IDS`) replaces the old
   * hardcoded OpenAI-only provider id; `options.allowStubFallback` threads the caller's explicit
   * opt-in (see `GENERATE_SCHEMA`'s `allowStubFallback` field) into the engine's own stub-fallback
   * gate (`MediaDispatchEngineOptions.allowStubFallback`) — never enabled unless the caller asked.
   */
  generateMedia?: (
    required: {
      request: { surface: "image"; model: string; prompt: string };
      credentials: ImageGenerationCredential;
      options: { providerId: string; allowStubFallback: boolean; httpClient: HttpClientPort; registry: TRegistry };
    },
    optional?: { signal?: AbortSignal }
  ) => Promise<GeneratedImageBytes>;
  /**
   * The credential-env lookup table the credential resolver's env fallback reads from.
   * Defaults to the real `process.env` in production — the composition root passes nothing and gets
   * this machine's actual environment, which is the whole point. Tests inject a fixed map (`{}` included) so a regression run's
   * pass/fail can never depend on which environment variables happen to be set on the machine that
   * happens to run it.
   */
  env?: Record<string, string | undefined>;
}
