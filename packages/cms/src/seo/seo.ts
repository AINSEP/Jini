import type { JsonValue } from "@jini-ai/core/primitives";
import type {
  OriginRegistryPort,
  VerifiedOrigin,
} from "@jini-ai/core/contracts/server/verified-origin";
import type { SeoPostRecord as PostRecord, SeoPostReadPort, SeoSettingsReaderPort, SeoUrlsPort, SeoLivenessPort } from "./ports.js";
import { resolveWorkspaceOrigin, toAbsoluteUrl } from "./absolute-url.js";
import { SeoEntryNotFoundError } from "./errors.js";
import { resolveSeoImageDetails, type SeoImageDetails, type ResolveSeoImageRefDeps } from "./media.js";
/** Featured image (2026-10-05) as a share-image ref: the core "public" transform every `/m/` URL
 *  already serves (`deps.ts`'s registration). */
function featuredImageRef(post: PostRecord): string | undefined {
  return post.featuredMediaId ? `${post.featuredMediaId}:public` : undefined;
}
import type { OpenGraphType, SeoAnalysis, SeoExtFields, SeoIssue, SeoMeta } from "./types.js";

/**
 * @file `getEntryMeta`/`analyzeEntry` (ADR-PIPE-008 Decision, C-001/C-002) —
 * the pure effective-meta evaluator, per-field precedence (behavior.spec.md
 * §1.1): override ▸ site default ▸ derived. Consumed by the
 * admin preview, the public render (via `page-head-contributor.ts`), and
 * `analyzeEntry` — the one evaluator, no back door (INV-09). Never writes
 * anything — reads only, via injected deps.
 * The public home render supplies its configured site title as a fallback below explicit SEO
 * overrides; consumers without that render context retain the entry-title template.
 */

export const SEO_NAMESPACE = "site.seo";

/** Content-type -> JSON-LD `@type` map (behavior.spec.md §1.1/§3; REQ-07). */
const CONTENT_TYPE_SCHEMA_MAP: Record<PostRecord["kind"], string> = {
  post: "Article",
  page: "WebPage",
};

function isJsonObjectLike(value: unknown): value is { type?: unknown; text?: unknown; content?: unknown[] } {
  return typeof value === "object" && value !== null;
}

/** Plain-text extraction over a TipTap/ProseMirror-style doc (for the derived-excerpt fallback). */
function extractPlainText(node: unknown): string {
  if (!isJsonObjectLike(node)) return "";
  const parts: string[] = [];
  if (typeof node.text === "string") parts.push(node.text);
  if (Array.isArray(node.content)) {
    for (const child of node.content) parts.push(extractPlainText(child));
  }
  return parts.join(" ");
}

const EXCERPT_MAX_LENGTH = 160;

/** override > site default > derived excerpt (behavior.spec.md §1.1). Derivation reads whichever
 *  body column `bodyFormat` says is live — `bodyJson` (TipTap doc) or `bodyHtml` (bespoke-HTML
 *  Page) — so an html-format Page gets a real excerpt instead of
 *  silently resolving to `undefined`. Exported for the RSS feed (`feed.ts`), whose item description
 *  is the post's own excerpt, never the site-wide default. */
export function deriveExcerpt(required: { post: PostRecord; postRepo: Pick<SeoPostReadPort, "extractPlainText"> }, _optional: Record<string, never> = {}): string | undefined {
  const { post, postRepo } = required;
  const rawText = post.bodyFormat === "html" ? postRepo.extractPlainText({ html: post.bodyHtml ?? "" }) : extractPlainText(post.bodyJson);
  const text = rawText.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > EXCERPT_MAX_LENGTH ? `${text.slice(0, EXCERPT_MAX_LENGTH).trim()}…` : text;
}

function parseOverrides(post: PostRecord): SeoExtFields {
  if (!post.seoExtJson) return {};
  try {
    return JSON.parse(post.seoExtJson) as SeoExtFields;
  } catch {
    return {};
  }
}

/**
 * behavior.spec.md §1.1's `robots.noindex` row needs to know whether the
 * workspace's `default_robots_noindex` was EXPLICITLY configured (site
 * default present) vs. still resting on the ledger's own schema default
 * (site default effectively absent) — `getSeoSettings` alone can't
 * distinguish these (it only returns the resolved value, per
 * `settings.ts`'s doc comment), so this reads the raw `getEffective`
 * `sourceLayer` directly. Only `noindex` needs this: `nofollow`'s derived
 * and default outcomes are identical (`false`), so no test/behavior depends
 * on distinguishing them there.
 */
export interface GetEntryMetaDeps {
  postRepo: SeoPostReadPort;
  settings: SeoSettingsReaderPort;
  media: ResolveSeoImageRefDeps;
  /** Host-owned share-card variant; omitted preserves persisted transform choices. */
  shareImageTransform?: string | undefined;
  /** Detached external body-cover fallback: its projected OG override must not feed Twitter. */
  ogOnlyCoverImage?: string | undefined;
  /** Request/destination base URL, scoped to one render; never persisted as workspace identity. */
  renderBaseUrl?: string | undefined;
  originRegistry: OriginRegistryPort;
  runtimeMode: string;
  urls: SeoUrlsPort;
  liveness: SeoLivenessPort;
  clock: { nowIso(): string };
}

export interface GetEntryMetaInput {
  workspaceId: string;
  entryId: string;
  /** Public home render only: configured site title, below an explicit SEO title and above the page-title template. */
  homeTitle?: string | undefined;
}

type ResolvedSeoSettings = Awaited<ReturnType<SeoSettingsReaderPort["getSeoSettings"]>>;

/** Canonical: explicit override (including cross-domain, EC-10), routing, then the post path.
 * The host's serving/deploy base joins relative paths for this render; it never changes security
 * evidence. Non-render callers retain the verified-workspace fallback and disclose relative paths
 * when neither context is available. One URL join keeps canonical, OG, sitemap and feed aligned.
 */
async function resolveCanonical(
  deps: GetEntryMetaDeps,
  post: PostRecord,
  overrides: SeoExtFields,
  workspaceId: string,
  origin: VerifiedOrigin | undefined
): Promise<string> {
  const routed = await deps.urls.urlFor({
    target: { kind: "entryRef", entryId: post.id, contentType: post.kind },
    ctx: { workspaceId },
  });
  return toAbsoluteUrl({ origin, baseUrl: deps.renderBaseUrl, path: overrides.canonical ?? routed?.canonicalUrl ?? deps.urls.postPublicPath({ slug: post.slug }) });
}

/** robots: override > site default > derived (draft-safety fallback for noindex, EC-11). */
async function resolveRobots(
  deps: GetEntryMetaDeps,
  post: PostRecord,
  overrides: SeoExtFields,
  settings: ResolvedSeoSettings,
  workspaceId: string
): Promise<{ noindex: boolean; nofollow: boolean }> {
  let noindex: boolean;
  if (overrides.noindex !== undefined) {
    noindex = overrides.noindex;
  } else if (await deps.settings.isDefaultRobotsNoindexExplicitlySet({ workspaceId })) {
    noindex = settings.defaultRobots.noindex;
  } else {
    // 2026-09-05 fix: `softDelete` (post.ts) stamps only `deletedAt`/`updatedAt`/`version` — it
    // never clears `status`, so a post that was `published` when trashed stays `status:
    // "published"` forever and the status check alone can't catch it. `postRepo.findById` (this
    // function's own read, above) is documented trash-BLIND, so this derived fallback must check
    // `isTrashed` itself, same as `computeIndexableEntries` (sitemap.ts) and
    // `scanEntriesForAsset` (media-rendition.ts) already do at their own read
    // boundaries. `getEntryMeta` is "the one evaluator, no back door" for admin preview, public
    // render, and `analyzeEntry` alike (this file's header) — a trashed entry must resolve
    // noindex:true through every one of those consumers, not just the ones that happen to gate
    // trash upstream before calling in.
    // Scheduled publishing (2026-10-05): a not-yet-live scheduled row is noindex like a draft.
    noindex = post.status !== "published" || deps.postRepo.isTrashed({ post }) || deps.liveness.isScheduledAt({ post, nowIso: deps.clock.nowIso() });
  }
  // No trailing `false` fallback: `SeoSettings.defaultRobots` is a required `RobotsDirective`
  // (both booleans), so the site default always resolves.
  const nofollow = overrides.nofollow ?? settings.defaultRobots.nofollow;
  return { noindex, nofollow };
}

/** Internal selection ref also exists when an older host omits shareImageTransform/imageRef. */
type ResolvedShareImage = SeoImageDetails & { sourceRef: string };

/** The first of `refs` that resolves through media, or `undefined`. @complexity O(r) resolves. */
async function firstResolvedImage(deps: GetEntryMetaDeps, workspaceId: string, refs: ReadonlyArray<string | undefined>): Promise<ResolvedShareImage | undefined> {
  for (const ref of refs) {
    if (!ref) continue;
    const resolved = await resolveSeoImageDetails({ deps: deps.media, input: { workspaceId, ref } }, { transformName: deps.shareImageTransform });
    if (resolved) return { ...resolved, sourceRef: ref.trim() };
  }
  return undefined;
}

/** openGraph/twitter image refs resolve through media (fail-soft, EC-07), then joined onto the
 *  workspace's verified origin ({@link toAbsoluteUrl}) — `resolveSeoImageRef` returns either an
 *  already-absolute ref (passed through unchanged) or the site-relative `/m/{assetId}/...` URL
 *  contract, which needs the same absolutizing every other SEO URL does; crawlers
 *  require `og:image` to be absolute, same as `og:url`. */
async function resolveShareImages(
  { deps, post, overrides, settings, workspaceId, origin }: {
    deps: GetEntryMetaDeps; post: PostRecord; overrides: SeoExtFields;
    settings: ResolvedSeoSettings; workspaceId: string; origin: VerifiedOrigin | undefined;
  },
  _optional: Record<string, never> = {},
): Promise<{ ogImage: ResolvedShareImage | undefined; twitterImage: ResolvedShareImage | undefined }> {
  // Precedence: twitter override > OG override > the entry's featured image > the site default;
  // OG uses the same chain without the twitter override. An
  // override is final (unresolved means no image, as before); a featured image that no longer
  // resolves (trashed, deleted) falls through to the site default rather than leaving none.
  const fallbacks = [featuredImageRef(post), settings.defaultOgImage];
  const ogImageResolved = await firstResolvedImage(deps, workspaceId, overrides.ogImage ? [overrides.ogImage] : fallbacks);
  // Authored OG overrides still feed Twitter, even when their URL equals the body image. Only
  // the cover adapter's transient projection is excluded; Twitter keeps its normal site default.
  const ogOnly = deps.ogOnlyCoverImage !== undefined && deps.ogOnlyCoverImage === overrides.ogImage;
  const twitterRefs = overrides.twitterImage ? [overrides.twitterImage] : ogOnly ? fallbacks : undefined;
  const twitterImageResolved = twitterRefs ? await firstResolvedImage(deps, workspaceId, twitterRefs) : ogImageResolved;
  return {
    ogImage: ogImageResolved ? { ...ogImageResolved, url: toAbsoluteUrl({ origin, baseUrl: deps.renderBaseUrl, path: ogImageResolved.url }) } : undefined,
    twitterImage: twitterImageResolved ? { ...twitterImageResolved, url: toAbsoluteUrl({ origin, baseUrl: deps.renderBaseUrl, path: twitterImageResolved.url }) } : undefined,
  };
}

/** title: override, else titleTemplate applied to entry.title. description: override > site default >
 *  derived excerpt > omitted. */
function resolveTitleAndDescription(
  post: PostRecord,
  overrides: SeoExtFields,
  settings: ResolvedSeoSettings,
  postRepo: SeoPostReadPort
): { title: string; description: string | undefined } {
  // title is never empty — entry.title is itself validated non-empty at the post write
  // chokepoint, and %s substitution never drops it.
  const title = overrides.title ?? settings.titleTemplate.replaceAll("%s", () => post.title);
  const description = overrides.description ?? settings.defaultDescription ?? deriveExcerpt({ post, postRepo });
  return { title, description };
}

/** ogType/schemaType (REQ-07): override, else derived from the entry's content kind. */
function resolveContentTypeFields(
  post: PostRecord,
  overrides: SeoExtFields
): { ogType: OpenGraphType; schemaType: string } {
  const ogType = overrides.ogType ?? (post.kind === "page" ? "website" : "article");
  const schemaType = overrides.schemaType ?? CONTENT_TYPE_SCHEMA_MAP[post.kind];
  return { ogType, schemaType };
}

function buildOpenGraph(
  post: PostRecord,
  overrides: SeoExtFields,
  title: string,
  description: string | undefined,
  ogType: OpenGraphType,
  canonical: string,
  ogImage: ResolvedShareImage | undefined
): SeoMeta["openGraph"] {
  return {
    title: overrides.ogTitle ?? title,
    description: overrides.ogDescription ?? description,
    type: ogType,
    url: canonical,
    image: ogImage?.url,
    ...openGraphImageFields({ post, overrides }, { ogImage }),
    siteName: undefined,
  };
}

/** The optional `og:image` metadata keys, each present only when known (key order is part of the shape). */
function openGraphImageFields(
  required: { post: PostRecord; overrides: SeoExtFields },
  optional: { ogImage?: ResolvedShareImage | undefined } = {}
): Partial<SeoMeta["openGraph"]> {
  const { post, overrides } = required;
  const { ogImage } = optional;
  return {
    ...(ogImage?.ref === undefined ? {} : { imageRef: ogImage.ref }),
    ...(ogImage ? { imageSource: shareImageSource({ post, overrides, ogImage }) } : {}),
    ...(overrides.ogImage ? { imageOverridden: true as const } : {}),
    ...imageOutputFields({ ogImage }),
  };
}

/** The resolved transform's output dimensions and MIME type, each present only when known. */
function imageOutputFields(
  required: { ogImage: SeoImageDetails | undefined },
  _optional: Record<string, never> = {}
): Pick<SeoMeta["openGraph"], "imageWidth" | "imageHeight" | "imageType"> {
  const { ogImage } = required;
  return {
    ...(ogImage?.width === undefined ? {} : { imageWidth: ogImage.width }),
    ...(ogImage?.height === undefined ? {} : { imageHeight: ogImage.height }),
    ...(ogImage?.type === undefined ? {} : { imageType: ogImage.type }),
  };
}

/** Where the resolved share image came from: the entry's own override, its featured image, or the site default. */
function shareImageSource(required: { post: PostRecord; overrides: SeoExtFields; ogImage: ResolvedShareImage }): "override" | "content" | "default" {
  const { post, overrides, ogImage } = required;
  if (overrides.ogImage) return "override";
  return ogImage.sourceRef === featuredImageRef(post) ? "content" : "default";
}

function buildTwitter(
  overrides: SeoExtFields,
  title: string,
  description: string | undefined,
  twitterImage: SeoImageDetails | undefined,
  settings: ResolvedSeoSettings
): SeoMeta["twitter"] {
  return {
    card: overrides.twitterCard ?? "summary_large_image",
    title: overrides.twitterTitle ?? overrides.ogTitle ?? title,
    description: overrides.twitterDescription ?? overrides.ogDescription ?? description,
    image: twitterImage?.url,
    ...(twitterImage?.ref === undefined ? {} : { imageRef: twitterImage.ref }),
    site: settings.twitterSite,
  };
}

/** JSON-LD `@type` (REQ-07) plus the headline/name field, which differs by content kind. */
function buildJsonLdEntry(post: PostRecord, schemaType: string, title: string, description: string | undefined): Record<string, JsonValue> {
  const jsonLdEntry: Record<string, JsonValue> = {
    "@context": "https://schema.org",
    "@type": schemaType,
    ...(post.kind === "post" ? { headline: title } : { name: title }),
  };
  if (description) jsonLdEntry.description = description;
  return jsonLdEntry;
}

/**
 * Resolves the effective `SeoMeta` for one entry (override ▸ site default ▸
 * derived, per field — behavior.spec.md §1.1). Never partial.
 * The public head contributor can supply `homeTitle` for the root page; callers that omit it
 * retain the entry-title template. Explicit SEO/share-title overrides still win.
 *
 * @complexity O(1) — one post read, one settings resolution (8 bounded
 * `getEffective` reads), up to 2 media lookups, one origin lookup (2026-09-03,
 * absolute-URL fix — {@link resolveWorkspaceOrigin}).
 */
export async function getEntryMeta(required: { deps: GetEntryMetaDeps; input: GetEntryMetaInput }, _optional: Record<string, never> = {}): Promise<SeoMeta & { version: number }> {
  const { deps, input } = required;
  const post = await deps.postRepo.findById({ workspaceId: input.workspaceId, id: input.entryId });
  if (!post) throw new SeoEntryNotFoundError(`entry '${input.entryId}' was not found`);

  const overrides = parseOverrides(post);
  const settings = await deps.settings.getSeoSettings({ workspaceId: input.workspaceId });

  const origin = deps.renderBaseUrl ? undefined : await resolveWorkspaceOrigin({ originRegistry: deps.originRegistry, workspaceId: input.workspaceId, runtimeMode: deps.runtimeMode });
  const { title: entryTitle, description } = resolveTitleAndDescription(post, overrides, settings, deps.postRepo);
  const title = overrides.title ?? input.homeTitle ?? entryTitle;
  const canonical = await resolveCanonical(deps, post, overrides, input.workspaceId, origin);
  const { noindex, nofollow } = await resolveRobots(deps, post, overrides, settings, input.workspaceId);
  const { ogImage, twitterImage } = await resolveShareImages({ deps, post, overrides, settings, workspaceId: input.workspaceId, origin });
  const { ogType, schemaType } = resolveContentTypeFields(post, overrides);

  return {
    version: post.version,
    title,
    description,
    canonical,
    robots: { noindex, nofollow },
    openGraph: buildOpenGraph(post, overrides, title, description, ogType, canonical, ogImage),
    twitter: buildTwitter(overrides, title, description, twitterImage, settings),
    jsonLd: [buildJsonLdEntry(post, schemaType, title, description)],
  };
}

/** REQ-14 — SEO analysis over `getEntryMeta`'s resolved result (pure decision, no additional I/O). */
export async function analyzeEntry(
  required: { deps: GetEntryMetaDeps; input: GetEntryMetaInput },
  _optional: Record<string, never> = {}
): Promise<SeoAnalysis> {
  const { deps, input } = required;
  const resolved = await getEntryMeta({ deps, input });
  const issues: SeoIssue[] = [];

  if (!resolved.title) {
    issues.push({ code: "missing_title", severity: "error", message: "Title is missing.", field: "title" });
  }
  if (!resolved.description) {
    issues.push({
      code: "missing_description",
      severity: "warning",
      message: "Description is missing.",
      field: "description",
    });
  }

  const score = Math.max(0, 100 - issues.length * 20);

  return { entryId: input.entryId, score, issues, resolved };
}
