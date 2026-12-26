import { MAX_HTML_EMBEDS_PER_PAGE, MAX_EMBED_ID_LENGTH } from '../widgets/markers/limits.js';
import { scanEmbedMarkers, type EmbedMarker } from '../widgets/markers/marker.js';

/**
 * Canonical reference projection for page HTML.
 * A slug addresses a single record through its unique workspace-scoped key. A name was reserved
 * for fuzzy lookup across records. The renderer has no resolver for that hint.
 */

/**
 * One embed reference found in a Page's `body_html`. `type` is deliberately a free string (see the
 * HTML renderer's embed rationale). The scanner leaves type validation to the resolver. `id`, `slug`,
 * `name`, and `variant` are `null` when the config key is absent or not a string (or, for `id`/
 * `slug`, out of {@link MAX_EMBED_ID_LENGTH} bounds) — the scanner reports what is literally written
 * in the markup; deciding whether an absent/invalid key makes the reference resolvable is a
 * resolver-side concern (`resolver-service.ts`), not a scanner-side one.
 *
 * Kept as a narrow projection of `EmbedMarker.config` rather than replaced by it: every resolver in
 * `HTML_EMBED_RESOLVERS` reads exactly these five fields, and `null`-for-absent is the shape their
 * skip branches already test. A resolver needing a new key reads it off the marker config directly
 * — this interface is the compatibility seam, not a ceiling.
 */
export interface PageHtmlEmbedRef {
  /** Occurrence identity for placement overrides sharing one saved widget. */
  readonly placementKey?: string;
  readonly type: string;
  readonly id: string | null;
  /** See this file's header for why this is NOT the same mechanism as `name` below, despite the
   *  similar shape — `slug` targets a database-unique column, `name` a never-implemented fuzzy match. */
  readonly slug: string | null;
  readonly name: string | null;
  readonly variant: string | null;
  /**
   * `false` only when the config key is the literal JSON boolean `false`; every other case
   * (absent, `true`, or any non-boolean value) is `true` (2026-09-04). Today read only by the
   * `"content"` resolver (`resolver-service.ts`'s `resolveContentTypeEmbeds`), which threads it
   * into the `"post-content"` IR's `props.header` so `render.ts`'s `renderWidgetPostContent` can
   * skip its `.post-detail-header` (`<h1>` + date byline) wrapper — previously unconditional
   * application code a template had no way to opt out of, forcing a `display:none` CSS workaround
   * for a homepage doc-format row that does not want a dated byline. `true`-by-default is load-
   * bearing: no existing template (a `kind:"post"` detail page, the listing page, `about`, `docs`)
   * carries a `header` key, and this default is what keeps every one of them rendering byte-
   * identically to before this field existed. Not read by `"widget"`/`"media"`/the legacy `"post"`
   * type — this is a `"content"`-marker-specific concern, not a general marker attribute.
   */
  readonly header: boolean;
  readonly mode?: "html";
  /** Full inline configuration for compound embeds; existing scalar projections remain stable. */
  readonly config?: Readonly<Record<string, unknown>>;
}

/** One config key as a string, or `null` when absent or of any other JSON type. The resolvers'
 * `null`-means-unusable branches predate JSON configs and stay correct unchanged: a non-string
 * `"id": 7` is exactly as unusable as a missing one. */
function configString(config: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = config[key];
  return typeof value === "string" ? value : null;
}

/** `null` when `rawId` is absent, empty, or beyond {@link MAX_EMBED_ID_LENGTH} — a bound too long to
 * safely carry into a `Map`/`Set` key or an `entry_refs` row (see {@link MAX_EMBED_ID_LENGTH}'s own
 * doc), same sanity check the old `data-widget-embed`/`data-form-embed` convention applied. Also used
 * for `slug` — same resource-cost reasoning applies to a slug string
 * carried into a repo lookup key, even though `id` and `slug` name two independently-validated marker
 * keys, not one value under two spellings. */
function normalizeEmbedId(rawId: string | null): string | null {
  if (rawId === null || rawId.length === 0 || rawId.length > MAX_EMBED_ID_LENGTH) return null;
  return rawId;
}

/** Inline galleries/media and plugin exports have no target entity. Key them by occurrence so
 * repeated markers with different layouts/captions/props cannot overwrite each other's resolved IR,
 * even with an authored id. Ordinary entity refs retain their ids. */
function occurrenceEmbedId({ marker }: { marker: EmbedMarker }, _optional: Record<string, never> = {}): string | null {
  const type = marker.type.toLowerCase();
  if (type === "gallery" || type === "plugin") return `${type}:${marker.occurrence}`;
  const inlineMedia = type === "media" && ["content", "items", "html"].some(key => marker.config[key] !== undefined);
  return inlineMedia ? `media:${marker.occurrence}` : normalizeEmbedId(configString(marker.config, "id"));
}

/** Project a parsed marker onto the fields the resolvers read. `type` is lowercased here, as
 * the old attribute pattern's `i` flag did — a config is hand-authored JSON, so `"Widget"` must keep
 * reaching the same resolver `"widget"` does. Plugin config is carried intact for the admission port. */
export function toEmbedRef({ marker }: { marker: EmbedMarker }, _optional: Record<string, never> = {}): PageHtmlEmbedRef {
  return {
    type: marker.type.toLowerCase(),
    // Only saved widget overlays use placement keys. Inline Media content already has its own
    // occurrence id below; a second key would make rendering miss the resolver's media:<n> result.
    ...(marker.type.toLowerCase() === "widget" && marker.config.content !== undefined ? { placementKey: `placement:${marker.occurrence}` } : {}),
    // Inline galleries/media and plugin exports resolve by occurrence, never an authored id.
    id: occurrenceEmbedId({ marker }),
    slug: normalizeEmbedId(configString(marker.config, "slug")),
    name: configString(marker.config, "name"),
    variant: configString(marker.config, "variant"),
    // Only the literal boolean false opts out; absent and malformed values keep the header.
    header: marker.config.header !== false,
    ...(marker.config.mode === "html" ? { mode: "html" as const } : {}),
    config: marker.config,
  };
}

/** Shares the bounded marker projection with rendering. Legacy widget markup is normalized by the render caller. */
export function scanHtmlEmbedReferences({ html }: { html: string }, _optional: Record<string, never> = {}): PageHtmlEmbedRef[] {
  const refs: PageHtmlEmbedRef[] = [];
  for (const marker of scanEmbedMarkers({ html }).markers) {
    refs.push(toEmbedRef({ marker }));
    if (refs.length >= MAX_HTML_EMBEDS_PER_PAGE) break;
  }
  return refs;
}
