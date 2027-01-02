/**
 * @file The page editor's save plumbing: writing the row then its HTML body, applying a full or
 * partial success, and turning a failed save into the editor's message. A verbatim move out of
 * `use-page-editor.hooks.ts` (its size ratchet), no behavior change.
 */

import { withServerDetail } from "../../server-detail.js";
import type { PageEditorPort } from "@jini-ai/core/contracts/site/content-editor-ports";

export interface PageSavePlan {
  canSaveHtml: boolean;
  /** True when the HTML being saved is exactly the body of the row this save is based on. Publishing
   *  then keeps the metadata-first order: the stored body is already the right one, and a person who
   *  may publish but not author HTML must still be able to publish. */
  htmlUnchanged?: boolean;
  statusToWrite: "draft" | "published";
  updatePostPayload: {
    title: string;
    slug: string;
    status: "draft" | "published";
    templateChoice: string | null;
    bodyJson?: Record<string, unknown>;
    /** The optimistic-concurrency basis — the `version` this editor loaded, NOT a writable field.
     *  The server compares it and answers `409 VERSION_CONFLICT` when a newer save has superseded
     *  it. See {@link buildPageSavePlan} for why this write, not the HTML one, carries it. */
    expectedVersion: number;
  };
}

interface PageMetadataSetters<Row> {
  setPage: (page: Row) => void;
  setSlug: (slug: string) => void;
  setStatus: (status: "draft" | "published") => void;
  setSavedTemplateChoice: (value: string | null) => void;
}

/** `save`'s own "apply a successful write" step, named out of `save`'s body for the same
 *  complexity-ceiling reason {@link computeContentDirty} above documents (2026-09-05
 *  stale-settlement sweep: adding the generation guard pushed `save` over the gate). Called only
 *  once `save` has confirmed this call's generation is still current — see `save`'s own
 *  `settlement` doc — so every branch here runs unconditionally once reached. */
export function applySavedPage<Row extends { slug: string; status: "draft" | "published"; version: number }>(
  { updated, form, canSaveHtml, setters, t, locale, pageUnchangedSaveMessage, pageSaveSuccessMessage }: {
    updated: Row;
    form: { templateChoice: string | null; html: string; nextStatus?: "draft" | "published" | undefined; basisVersion: number };
    canSaveHtml: boolean;
    pageUnchangedSaveMessage: (required: { t: (required: { locale: string; key: string }) => string; locale: string; version: number }) => string;
    pageSaveSuccessMessage: (required: { t: (required: { locale: string; key: string }) => string; locale: string; canSaveHtml: boolean }) => string;
    setters: PageMetadataSetters<Row> & {
      setSavedHtml: (value: string) => void;
      setMessage: (value: string) => void;
    };
    t: (required: { locale: string; key: string }) => string;
    locale: string;
  },
  _options = {},
): void {
  applyPartialSave({ updated, form, setters });
  if (canSaveHtml) setters.setSavedHtml(form.html);
  if (form.nextStatus) setters.setStatus(form.nextStatus);
  // The server skips a save whose content matches what's stored and answers with the SAME version
  // (2026-10-10, no-op save guard), so an unchanged version means nothing new was written.
  const unchanged = form.nextStatus === undefined && updated.version === form.basisVersion;
  setters.setMessage(unchanged ? pageUnchangedSaveMessage({ t, locale, version: updated.version }) : pageSaveSuccessMessage({ t, locale, canSaveHtml }));
}

/**
 * The two writes a Page save makes, in the order that makes the version guard real.
 *
 * Metadata first, body second: metadata checks the version this editor loaded, then the HTML
 * request carries the version that successful metadata save returned. A save between those requests
 * is refused by the HTML store instead of overwriting the other editor's body.
 *
 * A save that leaves the page published with a changed body runs in the other order, see {@link publishPage}: metadata
 * first would show visitors the old or blank body whenever the HTML write then failed.
 *
 * @returns The final stored row: the body write's response when it fired, the metadata write's
 *   otherwise. Reading the earlier one would hand the caller a `version` already one behind.
 * @complexity Time O(1) plus one or two requests; space O(1).
 */
export async function writePage<Row extends { slug: string; status: "draft" | "published"; version: number }>({ port, pageId, plan, html }: { port: Pick<PageEditorPort<Row, never, never, never>, "updatePost" | "updatePageHtml">; pageId: string; plan: PageSavePlan; html: string }, _options = {}
): Promise<Row> {
  if (plan.canSaveHtml && plan.statusToWrite === "published" && !plan.htmlUnchanged) return publishPage({ port, pageId, plan, html });
  const { post: updated } = await port.updatePost({ target: { id: pageId }, patch: plan.updatePostPayload });
  if (!plan.canSaveHtml) return updated;
  try {
    const { post: withBody } = await port.updatePageHtml({ id: pageId, html, expectedVersion: updated.version });
    return withBody;
  } catch (e) {
    // The metadata write above already landed — losing that fact here is exactly the partial-success
    // bug this wraps against (H1, 2026-09-20). See `PageBodyWriteError`'s own doc and
    // `applySaveFailure`'s handling of it.
    throw new PageBodyWriteError({ savedRow: updated, reason: e });
  }
}

/** {@link writePage}'s order for a page that ends up published: HTML first against the version this
 *  editor loaded, then the metadata and status against the version that HTML write returned. The page
 *  goes live, and its published event fires, only once its body is stored. */
async function publishPage<Row extends { slug: string; status: "draft" | "published"; version: number }>({ port, pageId, plan, html }: Parameters<typeof writePage<Row>>[0]): Promise<Row> {
  const { post: withBody } = await port.updatePageHtml({ id: pageId, html, expectedVersion: plan.updatePostPayload.expectedVersion });
  // The HTML write converted a document page, so the document body it replaced must not be sent again.
  const { bodyJson: _replaced, ...metadata } = plan.updatePostPayload;
  try {
    return (await port.updatePost({ target: { id: pageId }, patch: { ...metadata, expectedVersion: withBody.version } })).post;
  } catch (e) {
    throw new PageBodyWriteError({ savedRow: withBody, reason: e }, { savedPart: "html", cause: e });
  }
}

/** Thrown by {@link writePage} when the metadata write landed but the body write then failed. Carries
 *  `savedRow` — the metadata write's own response, the only successful outcome to have happened by
 *  the time this is thrown — so `applySaveFailure` can apply it without a second round-trip, and
 *  `reason`, whatever the body write itself threw, for the message shown to the operator.
 *
 *  `savedPart` is `"html"` for the opposite half: the body landed and the publish step failed.
 *  `savedRow` is then the HTML write's response, and `reason` what the metadata write threw. */
export class PageBodyWriteError<Row extends { slug: string; status: "draft" | "published"; version: number }> extends Error {
  readonly savedRow: Row;
  readonly reason: unknown;
  readonly savedPart: "metadata" | "html";

  constructor({ savedRow, reason }: { savedRow: Row; reason: unknown }, { savedPart = "metadata", cause }: { savedPart?: "metadata" | "html"; cause?: unknown } = {}) {
    super(savedPart === "html" ? "page metadata write failed after its body write already landed" : "page body write failed after its metadata write already landed", cause === undefined ? undefined : { cause });
    this.savedRow = savedRow;
    this.reason = reason;
    this.savedPart = savedPart;
  }
}

/** `applySaveFailure`'s own "apply what already succeeded" step for a {@link PageBodyWriteError} —
 *  the metadata write's response, applied EXCEPT `setSavedHtml`, so the body stays dirty and the next
 *  Save (or the operator noticing the banner) retries writing it rather than the editor quietly
 *  treating an unsaved body as saved. Deliberately narrower than {@link applySavedPage}: no
 *  `setMessage` (the caller shows the partial-failure text instead, via `pagePartialSaveMessage`) and
 *  no `nextStatus` override (the metadata write already wrote whatever status this attempt asked
 *  for, since it is what succeeded). */
export function applyPartialSave<Row extends { slug: string; status: "draft" | "published"; version: number }>(
  { updated, form, setters }: {
    updated: Row;
    form: { templateChoice: string | null };
    setters: PageMetadataSetters<Row>;
  },
  _options = {},
): void {
  setters.setPage(updated);
  setters.setSlug(updated.slug);
  setters.setStatus(updated.status);
  setters.setSavedTemplateChoice(form.templateChoice);
}

interface SaveFailureSetters<Row, Conflict> extends PageMetadataSetters<Row> {
  /** Optional so an existing host binding still compiles; without it a stored body stays marked unsaved. */
  setSavedHtml?: (value: string) => void;
  setSaveConflict: (value: Conflict) => void;
  setError: (value: string) => void;
}

/** {@link applySaveFailure}'s step for a {@link PageBodyWriteError} whose HTML landed but whose
 *  publish step failed: the stored body becomes the baseline, while the title, slug, status and
 *  template stay exactly as typed and still unsaved. Another person's save in between is the version
 *  conflict, with its own banner. */
function applyUnpublishedBody<Row extends { slug: string; status: "draft" | "published"; version: number }, Conflict>(
  { e, attemptedStatus, form, setters, t, locale, readVersionConflict, pagePartialSaveMessage }:
    Omit<Parameters<typeof applySaveFailure<Row, Conflict>>[0], "e" | "isUnexpectedServerFailure"> & { e: PageBodyWriteError<Row> },
): void {
  setters.setPage(e.savedRow);
  if (form.html !== undefined) setters.setSavedHtml?.(form.html);
  const conflict = readVersionConflict({ error: e.reason, attemptedStatus }, {});
  if (conflict) { setters.setSaveConflict(conflict); return; }
  setters.setError(pagePartialSaveMessage({ t, locale, reason: e.reason, savedPart: "html" }));
}

/** `runSave`'s own catch arm, named out of its body for the same complexity-ceiling reason
 *  {@link applySavedPage} above documents.
 *
 *  A {@link PageBodyWriteError} is handled FIRST and separately from the version conflict below: it
 *  is not a rejected save at all but a partial one, so it gets `applyPartialSave` plus
 *  `pagePartialSaveMessage` rather than either the conflict banner or the generic error line — see
 *  H1's own writeup (`ADS-memory/.local-artifacts/terra-admin-review-2026-09-20/plan-content.md`).
 *
 *  The version conflict is NOT folded into the generic error line either. The two need opposite
 *  reactions from the operator (a slug collision or a network blip: fix it and press Save again;
 *  this: pressing Save again replaces somebody's page), and the whole point of the route's distinct
 *  `code` is that the client no longer has to guess which it got — see `readVersionConflict`. */
export function applySaveFailure<Row extends { slug: string; status: "draft" | "published"; version: number }, Conflict>(
  { e, attemptedStatus, form, setters, t, locale, readVersionConflict, isUnexpectedServerFailure, pagePartialSaveMessage }: {
    e: unknown;
    readVersionConflict: (required: { error: unknown; attemptedStatus: "draft" | "published" | undefined }, optional?: Record<string, never>) => Conflict | null;
    isUnexpectedServerFailure: (required: { error: unknown }, optional?: Record<string, never>) => boolean;
    pagePartialSaveMessage: (required: { t: (required: { locale: string; key: string }) => string; locale: string; reason: unknown; savedPart?: "metadata" | "html" }) => string;
    attemptedStatus: "draft" | "published" | undefined;
    form: { templateChoice: string | null; html?: string };
    setters: SaveFailureSetters<Row, Conflict>;
    t: (required: { locale: string; key: string }) => string;
    locale: string;
  },
  _options = {},
): void {
  if (e instanceof PageBodyWriteError && e.savedPart === "html") {
    applyUnpublishedBody({ e: e as PageBodyWriteError<Row>, attemptedStatus, form, setters, t, locale, readVersionConflict, pagePartialSaveMessage });
    return;
  }
  if (e instanceof PageBodyWriteError) {
    applyPartialSave({ updated: (e as PageBodyWriteError<Row>).savedRow, form, setters });
    setters.setError(pagePartialSaveMessage({ t, locale, reason: e.reason }));
    return;
  }
  const conflict = readVersionConflict({ error: e, attemptedStatus }, {});
  if (conflict) {
    setters.setSaveConflict(conflict);
    return;
  }
  // A server or network failure already raised the shared failure notice (plain words, copyable details); repeating its raw message here would show it twice.
  if (isUnexpectedServerFailure({ error: e }, {})) { setters.setError(withServerDetail({ line: t({ locale, key: "Not saved. Your edits are still here." }), error: e })); return; }
  setters.setError(e instanceof Error ? e.message : refusalMessage({ base: t({ locale, key: "failed to save page" }), e }));
}

/** The fallback sentence plus the real content of a thrown non-Error, so the person (and whoever they paste it to) sees why. With nothing thrown there is nothing to add. @complexity O(size of e), capped at 300 characters. */
function refusalMessage({ base, e }: { base: string; e: unknown }): string {
  if (e === undefined || e === null) return base;
  let text: string;
  try { text = typeof e === "string" ? e : JSON.stringify(e) ?? String(e); } catch { text = String(e); }
  return `${base}: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`;
}
