import { isoBmffVideoBytes } from "./iso-bmff-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, vi } from "vitest";

import {
  MediaConflictError,
  MediaNotFoundError,
  MediaSourceImmutableError,
  MediaStillReferencedError,
  MediaValidationError,
  findMediaByIdOrSlug,
  getMediaById,
  isValidMediaSlugFormat,
  listMedia,
  purgeMedia,
  resolveWriteOnceSource,
  rollbackUploadedMedia,
  trashMedia,
  updateMediaMetadata,
  uploadMedia,
  uploadStagedVideo,
  MEDIA_MAX_DESCRIPTION_LENGTH,
} from "../media-service.js";
import type { BlobStorePort } from "../ports.js";
import type { MediaCleanupJournalInput } from "../media-service.js";
import {
  InMemoryAssetBlobRepo,
  InMemoryAssetRenditionRepo,
  InMemoryBlobGcJournalRepo,
  InMemoryMediaRepo,
} from "../repo.memory.js";
import { InMemoryBlobStore } from "../blob-store.memory.js";
import { DEFAULT_GC_GRACE_MS, runBlobGcDeletePass, runBlobGcUnlinkPass } from "../blob-gc.js";

const WORKSPACE_ID = "workspace-1";

/**
 * Shared deps builder (GC tests need a fast-forwardable clock —
 * same `setNow` closure pattern as `identity/__tests__/auth-service.test.ts`'s
 * `buildDeps`, so grace-period gating can be proven without a real sleep).
 */
function makeDeps() {
  let counter = 0;
  let currentNow = "2026-07-10T00:00:00.000Z";
  const deps = {
    createHash, clock: { nowMs: () => Date.parse(currentNow)},
    idGen: { newId: () => `id-${(counter += 1)}` },
    mediaRepo: new InMemoryMediaRepo({}),
    blobRepo: new InMemoryAssetBlobRepo({}),
    renditionRepo: new InMemoryAssetRenditionRepo({}),
    blobStore: new InMemoryBlobStore(),
    journalRepo: new InMemoryBlobGcJournalRepo({}),
    referenceCheck: { findReferences: async (): Promise<readonly string[]> => [] },
  };
  return { deps, setNow: (iso: string) => (currentNow = iso) };
}

function bytesFrom(content: string): Uint8Array {
  return new TextEncoder().encode(content);
}

test("SVG upload stores sanitized bytes under their own hash, deduplicates, and refuses SVG fonts", async () => {
  const { deps } = makeDeps();
  const { createHash } = await import("node:crypto");
  const malicious = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><path d="M0 0h10v10z"/></svg>';
  const input = { workspaceId: WORKSPACE_ID, filename: "logo.svg", contentType: "image/svg+xml", bytes: bytesFrom(malicious), createdByPrincipal: "owner" };
  const { media } = await uploadMedia({ deps, input });
  const blob = await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 });
  assert.ok(blob);
  const bytes = await deps.blobStore.get({ storageKey: blob.storageKey });
  assert.doesNotMatch(new TextDecoder().decode(bytes), /script|onload|alert/);
  assert.equal(media.source.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.notEqual(media.source.sha256, createHash("sha256").update(input.bytes).digest("hex"));
  const repeated = await uploadMedia({ deps, input: { ...input, bytes } });
  assert.equal(repeated.media.source.sha256, media.source.sha256);
  assert.equal((await deps.blobRepo.list({ workspaceId: WORKSPACE_ID })).length, 1);
  await assert.rejects(() => uploadMedia({ deps, input: { ...input, bytes: bytesFrom('<svg xmlns="http://www.w3.org/2000/svg"><font/></svg>') } }), /SVG fonts are not allowed/);
  assert.equal((await deps.mediaRepo.list({ workspaceId: WORKSPACE_ID })).length, 2);
});

test('keeps the folder and derivation on the asset while deduplicating its sealed bytes', async () => {
  const { deps } = makeDeps();
  const input = {
    workspaceId: WORKSPACE_ID, filename: 'graphic.png', contentType: 'image/png',
    bytes: bytesFrom('shared-content'), createdByPrincipal: 'owner',
  };
  const original = (await uploadMedia({ deps, input })).media;
  const provenance = { kind: 'derived' as const, operation: 'image.crop', sourceIds: [original.id], params: { width: 12 } };
  const derived = (await uploadMedia({ deps, input: { ...input, folderId: 'folder', provenance } })).media;
  assert.notEqual(derived.id, original.id);
  assert.equal(derived.source.sha256, original.source.sha256);
  assert.equal((await deps.blobRepo.list({ workspaceId: WORKSPACE_ID })).length, 1);
  const { media: stored } = await getMediaById({ deps, input: { workspaceId: WORKSPACE_ID, id: derived.id } });
  assert.equal(stored.folderId, 'folder');
  assert.deepEqual(stored.source.provenance, provenance);
  assert.deepEqual(original.source.provenance, { kind: 'upload' });
});

test("uploadMedia stores bytes, a media row, and an 'original' rendition", async () => {
  const { deps } = makeDeps();

  const { media } = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes: bytesFrom("hello-bytes"),
      filename: "cat.png",
      contentType: "image/png",
      createdByPrincipal: "user-1",
    },
  });

  assert.equal(media.title, "cat");
  assert.equal(media.status, "active");
  assert.equal(media.version, 1);
  assert.ok(media.source.sha256.length === 64);

  const renditions = await deps.renditionRepo.listByAsset({
    workspaceId: WORKSPACE_ID,
    assetId: media.id,
  });
  assert.equal(renditions.length, 1);
  assert.equal(renditions[0]!.transformName, "original");

  const blob = await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 });
  assert.ok(blob);
  assert.ok(await deps.blobStore.exists({ storageKey: blob!.storageKey }));
});

test("uploadMedia dedups identical bytes into one blob but two media rows", async () => {
  const { deps } = makeDeps();
  const bytes = bytesFrom("same-content");

  const first = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes,
      filename: "a.png",
      contentType: "image/png",
      createdByPrincipal: "user-1",
    },
  });
  const second = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes,
      filename: "b.png",
      contentType: "image/png",
      createdByPrincipal: "user-1",
    },
  });

  assert.notEqual(first.media.id, second.media.id);
  assert.equal(first.media.source.sha256, second.media.source.sha256);

  const { media } = await listMedia({ deps, input: { workspaceId: WORKSPACE_ID } });
  assert.equal(media.length, 2);

  // Only one asset_blobs row for the shared hash.
  const blob = await deps.blobRepo.findByHash({
    workspaceId: WORKSPACE_ID,
    sha256: first.media.source.sha256,
  });
  assert.ok(blob);
});

/** .MOV gap (owner 2026-10-31): QuickTime and M4V uploads are accepted as-is, never converted here. */
test("uploadMedia accepts .mov and .m4v originals as-is and records their sniffed video type", async () => {
  const { deps } = makeDeps();
  for (const [filename, contentType, brand] of [["clip.mov", "video/quicktime", "qt  "], ["clip.m4v", "video/x-m4v", "M4V "]] as const) {
    const bytes = isoBmffVideoBytes(brand);
    const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes, filename, contentType, createdByPrincipal: "user-1" } });
    assert.equal(media.source.contentType, contentType);
    assert.equal(media.originalFilename, filename);
    const blob = await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 });
    assert.ok(Buffer.from(await deps.blobStore.get({ storageKey: blob!.storageKey })).equals(bytes), "stored bytes are the original, unconverted");
  }
});

test("uploadMedia rejects a disallowed content type", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () =>
      uploadMedia({
        deps,
        input: {
          workspaceId: WORKSPACE_ID,
          bytes: bytesFrom("x"),
          filename: "malware.exe",
          contentType: "application/x-msdownload",
          createdByPrincipal: "user-1",
        },
      }),
    MediaValidationError
  );
});

test("uploadMedia rejects a file over the size cap", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () =>
      uploadMedia(
        {
          deps,
          input: {
            workspaceId: WORKSPACE_ID,
            bytes: bytesFrom("big-file-content"),
            filename: "big.png",
            contentType: "image/png",
            createdByPrincipal: "user-1",
          },
        },
        { maxUploadBytes: 4 }
      ),
    MediaValidationError
  );
});

/**
 * Covers the 2026-09-21 fix for the size-cap error's wording: it used to state the raw byte count
 * (`uploaded file exceeds the 5242880-byte size cap`), which is unreadable for a human and, worse,
 * was the ONLY place a caller could learn the actual configured cap now that `agent-tools.ts`'s
 * catalog description no longer states a specific number (see that file's own header — the
 * catalog is a module-load-time constant shared by every host, so it cannot state one host's
 * `maxUploadBytes` override without lying to every other host).
 */
test("uploadMedia's size-cap rejection states the limit in MB, not raw bytes", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () =>
      uploadMedia(
        {
          deps,
          input: {
            workspaceId: WORKSPACE_ID,
            bytes: new Uint8Array(6 * 1024 * 1024), // over the 5 MB cap below
            filename: "big.png",
            contentType: "image/png",
            createdByPrincipal: "user-1",
          },
        },
        { maxUploadBytes: 5 * 1024 * 1024 }
      ),
    (error: unknown) => {
      assert.match((error as Error).message, /the limit is 5 MB\./, "the message must state the configured cap in MB");
      assert.match((error as Error).message, /^That file is \d+(\.\d)? MB; /, "the message must also say how big the file was");
      assert.doesNotMatch((error as Error).message, /5242880/, "the message must not also state the raw byte count");
      return true;
    }
  );
});

test("uploadMedia rejects an empty file", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () =>
      uploadMedia({
        deps,
        input: {
          workspaceId: WORKSPACE_ID,
          bytes: new Uint8Array(0),
          filename: "empty.png",
          contentType: "image/png",
          createdByPrincipal: "user-1",
        },
      }),
    MediaValidationError
  );
});

test("getMediaById throws MediaNotFoundError for a missing id", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () => getMediaById({ deps, input: { workspaceId: WORKSPACE_ID, id: "missing" } }),
    MediaNotFoundError
  );
});

test("updateMediaMetadata updates only alt/caption/credit/title and bumps version", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes: bytesFrom("photo"),
      filename: "photo.jpg",
      contentType: "image/jpeg",
      createdByPrincipal: "user-1",
    },
  });

  const { media: updated } = await updateMediaMetadata({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      id: media.id,
      alt: "A cat",
      caption: "A very good cat",
      credit: "Photographer Name",
      title: "Cat Photo",
    },
  });

  assert.equal(updated.alt, "A cat");
  assert.equal(updated.caption, "A very good cat");
  assert.equal(updated.credit, "Photographer Name");
  assert.equal(updated.title, "Cat Photo");
  assert.equal(updated.version, 2);
  // source untouched
  assert.equal(updated.source.sha256, media.source.sha256);
});

/**
 * Media descriptions for semantic search (todo, Jini half): an optional plain-language `description`
 * an agent writes about what the media shows. Same omitted/cleared contract as `caption` — omitted
 * leaves it alone, an empty string clears it — but the key stays ABSENT on rows that never had one, so
 * a host adapter with no description column keeps round-tripping its rows unchanged.
 */
test("updateMediaMetadata sets, keeps and clears description", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom("dog"), filename: "dog.jpg", contentType: "image/jpeg", createdByPrincipal: "user-1" } });
  assert.equal("description" in media, false, "an upload without a description stores no description key");

  const { media: described } = await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, description: "  A brown dog asleep on a red sofa.  " } });
  assert.equal(described.description, "A brown dog asleep on a red sofa.");
  assert.equal((await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: media.id }))?.description, "A brown dog asleep on a red sofa.");

  const { media: kept } = await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, caption: "Nap time" } });
  assert.equal(kept.description, "A brown dog asleep on a red sofa.");

  const { media: cleared } = await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, description: "" } });
  assert.equal(cleared.description, "");
  assert.equal(cleared.caption, "Nap time");
});

test("description is capped at MEDIA_MAX_DESCRIPTION_LENGTH on update and upload, and nothing is written", async () => {
  const { deps } = makeDeps();
  const input = { workspaceId: WORKSPACE_ID, bytes: bytesFrom("long"), filename: "long.jpg", contentType: "image/jpeg", createdByPrincipal: "user-1" };
  const { media } = await uploadMedia({ deps, input: { ...input, description: ` ${"a".repeat(MEDIA_MAX_DESCRIPTION_LENGTH)} ` } });
  assert.equal(media.description, "a".repeat(MEDIA_MAX_DESCRIPTION_LENGTH), "the bound applies after trimming");

  const tooLong = "a".repeat(MEDIA_MAX_DESCRIPTION_LENGTH + 1);
  const message = new RegExp(`description must be ${MEDIA_MAX_DESCRIPTION_LENGTH} characters or fewer`);
  await assert.rejects(() => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, description: tooLong } }), (error: unknown) => error instanceof MediaValidationError && message.test(error.message));
  assert.equal((await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: media.id }))?.version, 1);

  const before = (await deps.mediaRepo.list({ workspaceId: WORKSPACE_ID })).length;
  await assert.rejects(() => uploadMedia({ deps, input: { ...input, bytes: bytesFrom("other"), description: tooLong } }), message);
  assert.equal((await deps.mediaRepo.list({ workspaceId: WORKSPACE_ID })).length, before);
  assert.equal(await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: createHash("sha256").update("other").digest("hex") }), null, "no blob was written");
});

test("updateMediaMetadata throws MediaNotFoundError for a missing id", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () =>
      updateMediaMetadata({
        deps,
        input: { workspaceId: WORKSPACE_ID, id: "missing", alt: "x" },
      }),
    MediaNotFoundError
  );
});

// ---------------------------------------------------------------------------
// slug (2026-09-07) — derivation, uniqueness, independence from title, and
// the id-or-slug lookup helper.
// ---------------------------------------------------------------------------

async function uploadWithTitle(deps: ReturnType<typeof makeDeps>["deps"], filename: string) {
  return uploadMedia({
    deps,
    input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom(filename), filename, contentType: "image/png", createdByPrincipal: "user-1" },
  });
}

test("uploadMedia derives a slug from the title", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "Woodnest Cabin Booking.png");
  assert.equal(media.title, "Woodnest Cabin Booking");
  assert.equal(media.slug, "woodnest-cabin-booking");
});

test("uploadMedia disambiguates a colliding derived slug with a numeric suffix", async () => {
  const { deps } = makeDeps();
  const first = await uploadWithTitle(deps, "cat.png");
  const second = await uploadWithTitle(deps, "cat.jpg");
  const third = await uploadWithTitle(deps, "CAT.webp"); // same slug after lowercasing, third collision

  assert.equal(first.media.slug, "cat");
  assert.equal(second.media.slug, "cat-2");
  assert.equal(third.media.slug, "cat-3");
});

test("uploadMedia falls back to 'untitled' when a non-empty title slugifies to nothing (adversarial: all-punctuation filename)", async () => {
  const { deps } = makeDeps();
  // `deriveTitleFromFilename` only strips the extension, so the title stays the non-empty "???" —
  // it is `slugifyMediaTitle` that strips every character down to "", exercising
  // `deriveUniqueMediaSlug`'s `|| "untitled"` fallback specifically, not `deriveTitleFromFilename`'s
  // own (different) empty-base fallback.
  const { media } = await uploadWithTitle(deps, "???.png");
  assert.equal(media.title, "???");
  assert.equal(media.slug, "untitled");
});

// ---------------------------------------------------------------------------
// Slug max-length cap (2026-09-07) — a live-DB backfill on real machine-generated titles surfaced
// derived slugs with no cap at all (two real rows inherited 60+ char slugs verbatim). These pin the
// fix: both the derive-on-upload path (truncate) and the explicit-edit path (reject), each following
// `post.ts`'s own MAX_SLUG_LENGTH=120 bound and per-path convention (see MEDIA_MAX_SLUG_LENGTH's doc).
// ---------------------------------------------------------------------------

test("uploadMedia truncates a title-derived slug to 120 characters, with no trailing dash left by the cut", async () => {
  const { deps } = makeDeps();
  // 119 "a"s + a space + 10 "b"s slugifies to 119 "a"s + "-" + 10 "b"s (130 chars); truncating that
  // to exactly 120 chars lands precisely on the dash, so the trailing-dash strip is load-bearing —
  // without it the slug would end "...aaa-", not a real word boundary.
  const title = `${"a".repeat(119)} ${"b".repeat(10)}`;
  const { media } = await uploadWithTitle(deps, `${title}.png`);
  assert.equal(media.slug, "a".repeat(119));
  assert.equal(media.slug.length, 119);
  assert.ok(!media.slug.endsWith("-"), "truncation must never leave a trailing dash");
});

test("uploadMedia: a collision on a 120-char-capped slug re-truncates the BASE (not the suffix) to keep the whole candidate within the cap", async () => {
  const { deps } = makeDeps();
  const longTitle = "a".repeat(200); // slugifies to itself (no non-alnum chars), well over the cap
  const first = await uploadWithTitle(deps, `${longTitle}.png`);
  const second = await uploadWithTitle(deps, `${longTitle}.jpg`); // same derived title, real collision

  assert.equal(first.media.slug, "a".repeat(120));
  assert.equal(second.media.slug, `${"a".repeat(118)}-2`);
  assert.equal(second.media.slug.length, 120);
  assert.notEqual(first.media.slug, second.media.slug);
});

test("uploadMedia: two titles that BOTH slugify to nothing collide on the 'untitled' fallback and are disambiguated like any other collision (adversarial: empty-slug collision, not just a single empty-slug upload)", async () => {
  const { deps } = makeDeps();
  // An empty derived slug is never itself insertable twice (that would collide on the unique index
  // as a raw "" value) — the "untitled" fallback base must go through the SAME suffix loop as any
  // other base, which this proves against two DIFFERENT titles that both strip to nothing.
  const first = await uploadWithTitle(deps, "???.png");
  const second = await uploadWithTitle(deps, "!!!.png");
  assert.equal(first.media.slug, "untitled");
  assert.equal(second.media.slug, "untitled-2");
});

test("updateMediaMetadata rejects a caller-supplied slug longer than 120 characters, naming the bound (mirrors post.ts's resolveExplicitSlug)", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  const overLongSlug = "a".repeat(121);
  await assert.rejects(
    () => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, slug: overLongSlug } }),
    (err: unknown) => {
      assert.ok(err instanceof MediaValidationError);
      assert.equal((err as Error).message, "slug must be 120 characters or fewer");
      return true;
    }
  );
});

test("updateMediaMetadata accepts a caller-supplied slug exactly 120 characters long", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  const exactSlug = "a".repeat(120);
  const { media: updated } = await updateMediaMetadata({
    deps,
    input: { workspaceId: WORKSPACE_ID, id: media.id, slug: exactSlug },
  });
  assert.equal(updated.slug, exactSlug);
});

test("updateMediaMetadata: renaming the title does NOT change the slug (independent fields)", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "original-name.png");
  const { media: updated } = await updateMediaMetadata({
    deps,
    input: { workspaceId: WORKSPACE_ID, id: media.id, title: "A Completely Different Title" },
  });
  assert.equal(updated.title, "A Completely Different Title");
  assert.equal(updated.slug, media.slug, "slug must survive a title-only edit unchanged");
});

test("updateMediaMetadata accepts an explicit slug edit, normalized to lowercase", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  const { media: updated } = await updateMediaMetadata({
    deps,
    input: { workspaceId: WORKSPACE_ID, id: media.id, slug: "Custom-Slug" },
  });
  assert.equal(updated.slug, "custom-slug");
});

test("updateMediaMetadata rejects a slug already claimed by a DIFFERENT row, naming the conflicting id (MediaConflictError)", async () => {
  const { deps } = makeDeps();
  const { media: first } = await uploadWithTitle(deps, "first.png");
  const { media: second } = await uploadWithTitle(deps, "second.png");

  await assert.rejects(
    () => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: second.id, slug: first.slug } }),
    (err: unknown) => {
      assert.ok(err instanceof MediaConflictError);
      assert.match((err as Error).message, new RegExp(`'${first.slug}'.*${first.id}`));
      return true;
    }
  );
});

test("updateMediaMetadata allows a row to keep claiming its OWN current slug (not a self-conflict)", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  const { media: updated } = await updateMediaMetadata({
    deps,
    input: { workspaceId: WORKSPACE_ID, id: media.id, slug: media.slug, alt: "still fine" },
  });
  assert.equal(updated.slug, media.slug);
  assert.equal(updated.alt, "still fine");
});

test("updateMediaMetadata rejects a malformed slug (uppercase/space/symbol) with MediaValidationError", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  await assert.rejects(
    () => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, slug: "not a slug!" } }),
    MediaValidationError
  );
});

// ---------------------------------------------------------------------------
// htmlAttributes (2026-09-07) — write-path enforcement of the html-attributes.ts allowlist.
// ---------------------------------------------------------------------------

test("uploadMedia defaults htmlAttributes to null (no upload-time UI for it, matching cssClass)", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  assert.equal(media.htmlAttributes, null);
});

test("updateMediaMetadata stores a valid htmlAttributes string verbatim (trimmed)", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  const { media: updated } = await updateMediaMetadata({
    deps,
    input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: '  data-motion="fade-in" loading="lazy"  ' },
  });
  assert.equal(updated.htmlAttributes, 'data-motion="fade-in" loading="lazy"');
});

test("updateMediaMetadata: an htmlAttributes string that trims to empty is stored as null (cssClass's identical convention)", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: "data-motion=\"fade\"" } });
  const { media: cleared } = await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: "   " } });
  assert.equal(cleared.htmlAttributes, null);
});

test("updateMediaMetadata: explicit null clears htmlAttributes back to not-set", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: "muted" } });
  const { media: cleared } = await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: null } });
  assert.equal(cleared.htmlAttributes, null);
});

test("updateMediaMetadata: omitting htmlAttributes leaves the stored value unchanged", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: "muted" } });
  const { media: updated } = await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, alt: "new alt" } });
  assert.equal(updated.htmlAttributes, "muted");
  assert.equal(updated.alt, "new alt");
});

test("updateMediaMetadata rejects an on* handler in htmlAttributes with MediaValidationError naming it, and writes NOTHING (not even the other fields in the same call)", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  await assert.rejects(
    () =>
      updateMediaMetadata({
        deps,
        input: { workspaceId: WORKSPACE_ID, id: media.id, alt: "should not be saved", htmlAttributes: 'onerror="alert(1)"' },
      }),
    (err: unknown) => {
      assert.ok(err instanceof MediaValidationError);
      assert.match((err as Error).message, /onerror/);
      return true;
    }
  );
  const { media: reread } = await getMediaById({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  assert.equal(reread.alt, media.alt, "a rejected htmlAttributes value must not let ANY field in the same call persist");
  assert.equal(reread.htmlAttributes, null);
});

test("updateMediaMetadata rejects a javascript: value in htmlAttributes even on an otherwise-allowed name", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  await assert.rejects(
    () => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: 'poster="javascript:alert(1)"' } }),
    (err: unknown) => {
      assert.ok(err instanceof MediaValidationError);
      assert.match((err as Error).message, /javascript:/);
      return true;
    }
  );
});

test("updateMediaMetadata rejects a disallowed attribute name in htmlAttributes, naming it", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "cat.png");
  await assert.rejects(
    () => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, htmlAttributes: 'style="color:red"' } }),
    (err: unknown) => {
      assert.ok(err instanceof MediaValidationError);
      assert.match((err as Error).message, /style/);
      return true;
    }
  );
});

test("findMediaByIdOrSlug resolves by slug, falls back to id, and returns null on a genuine miss", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "woodnest-cabin.png");

  const bySlug = await findMediaByIdOrSlug({ deps, input: { workspaceId: WORKSPACE_ID, idOrSlug: media.slug } });
  assert.equal(bySlug?.id, media.id);

  const byId = await findMediaByIdOrSlug({ deps, input: { workspaceId: WORKSPACE_ID, idOrSlug: media.id } });
  assert.equal(byId?.id, media.id);

  const miss = await findMediaByIdOrSlug({ deps, input: { workspaceId: WORKSPACE_ID, idOrSlug: "no-such-thing" } });
  assert.equal(miss, null);
});

test("resolveWriteOnceSource allows absent -> set, and rejects set -> different value", () => {
  // absent -> set is allowed
  const first = resolveWriteOnceSource({ existing: undefined, requestedSha256: "abc123" });
  assert.equal(first.sha256, "abc123");

  // set -> same value is idempotent (allowed)
  const same = resolveWriteOnceSource({ existing: { sha256: "abc123" }, requestedSha256: "abc123" });
  assert.equal(same.sha256, "abc123");

  // set -> different value is rejected (the adversarial case: an attempted
  // source-swap through whatever future path might try it)
  assert.throws(
    () => resolveWriteOnceSource({ existing: { sha256: "abc123" }, requestedSha256: "def456" }),
    MediaSourceImmutableError
  );
});

test("trashMedia soft-deletes and is idempotent on a second call", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes: bytesFrom("photo"),
      filename: "photo.jpg",
      contentType: "image/jpeg",
      createdByPrincipal: "user-1",
    },
  });

  const { media: trashed } = await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  assert.equal(trashed.status, "trashed");
  assert.equal(trashed.version, 2);

  const { media: trashedAgain } = await trashMedia({
    deps,
    input: { workspaceId: WORKSPACE_ID, id: media.id },
  });
  assert.equal(trashedAgain.version, 2); // no-op, version unchanged
});

test("purgeMedia 409s (MediaStillReferencedError) when the asset is not yet trashed", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes: bytesFrom("photo"),
      filename: "photo.jpg",
      contentType: "image/jpeg",
      createdByPrincipal: "user-1",
    },
  });

  await assert.rejects(
    () => purgeMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } }),
    MediaStillReferencedError
  );
});

test("purgeMedia removes the media row immediately but only TOMBSTONES an unshared blob (deletion is grace-gated, not immediate)", async () => {
  const { deps, setNow } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes: bytesFrom("solo-photo"),
      filename: "solo.jpg",
      contentType: "image/jpeg",
      createdByPrincipal: "user-1",
    },
  });
  const sha256 = media.source.sha256;
  const blobBefore = await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256 });
  const storageKey = blobBefore!.storageKey;

  await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  const { purged } = await purgeMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  assert.equal(purged, true);

  // Media row is gone immediately (unchanged deletion-ladder behavior).
  await assert.rejects(() => getMediaById({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } }), MediaNotFoundError);

  // The blob is only TOMBSTONED by purge — row and bytes both still exist
  // (: unlink only happens after a completed delete-pass, never as a. See docs/decisions/DR-004-journaled-blob-gc.md.
  // side effect of removing the media row).
  const blobAfterPurge = await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256 });
  assert.ok(blobAfterPurge);
  assert.equal(blobAfterPurge!.status, "tombstoned");
  assert.ok(blobAfterPurge!.tombstonedAt);
  assert.equal(await deps.blobStore.exists({ storageKey }), true);

  // Delete-pass refuses to run before gc_grace has elapsed.
  const tooEarly = await runBlobGcDeletePass({ deps, input: { workspaceId: WORKSPACE_ID, sha256 } });
  assert.equal(tooEarly.deleted, false);
  assert.equal(tooEarly.reason, "grace-period-not-elapsed");
  assert.equal(await deps.blobStore.exists({ storageKey }), true);

  // Fast-forward the fake clock past gc_grace (no real sleep) and rerun.
  setNow(new Date(new Date("2026-07-10T00:00:00.000Z").getTime() + DEFAULT_GC_GRACE_MS + 1000).toISOString());
  const onTime = await runBlobGcDeletePass({ deps, input: { workspaceId: WORKSPACE_ID, sha256 } });
  assert.equal(onTime.deleted, true);

  // Row deleted, but bytes are untouched until the unlink-pass drains the journal.
  const blobAfterDeletePass = await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256 });
  assert.equal(blobAfterDeletePass, null);
  assert.equal(await deps.blobStore.exists({ storageKey }), true);

  const { unlinked, skipped } = await runBlobGcUnlinkPass({ deps, input: { workspaceId: WORKSPACE_ID } });
  assert.deepEqual(unlinked, [sha256]);
  assert.deepEqual(skipped, []);
  assert.equal(await deps.blobStore.exists({ storageKey }), false);

  const renditionsAfter = await deps.renditionRepo.listByAsset({
    workspaceId: WORKSPACE_ID,
    assetId: media.id,
  });
  assert.equal(renditionsAfter.length, 0);
});

test("purgeMedia keeps blob bytes when a sibling row still shares the same hash (adversarial: shared-hash aggregate)", async () => {
  const { deps } = makeDeps();
  const bytes = bytesFrom("shared-bytes");

  const first = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes,
      filename: "first.jpg",
      contentType: "image/jpeg",
      createdByPrincipal: "user-1",
    },
  });
  const second = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes,
      filename: "second.jpg",
      contentType: "image/jpeg",
      createdByPrincipal: "user-1",
    },
  });

  await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: first.media.id } });
  await purgeMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: first.media.id } });

  // second row still references the same sha256 -> the tombstone-pass must
  // not tombstone the blob at all (isBlobUnreferenced is false), let alone
  // delete it.
  const blob = await deps.blobRepo.findByHash({
    workspaceId: WORKSPACE_ID,
    sha256: second.media.source.sha256,
  });
  assert.ok(blob);
  assert.equal(blob!.status, "active");
  assert.ok(await deps.blobStore.exists({ storageKey: blob!.storageKey }));

  const { media: stillThere } = await getMediaById({
    deps,
    input: { workspaceId: WORKSPACE_ID, id: second.media.id },
  });
  assert.equal(stillThere.id, second.media.id);
});

test("purgeMedia throws MediaNotFoundError for a missing id", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () => purgeMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: "missing" } }),
    MediaNotFoundError
  );
});

/**
 * Regression (2026-09-06): `image/avif` was absent from `DEFAULT_ALLOWED_MIME_TYPES`, so a
 * genuine `.avif` picked in the admin file input — or handed to the `media_upload_asset` agent
 * tool from the assistant chat, whose published schema enum is derived from this same Set —
 * was rejected outright. Paired with the `content-type-sniffer.ts` brand fix: accepting the type
 * without that fix would have been worse than the rejection, since the bytes would then have
 * been stored and served as `video/mp4`.
 */
test("uploadMedia accepts image/avif", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes: bytesFrom("avif-bytes"),
      filename: "ai-caps.avif",
      contentType: "image/avif",
      createdByPrincipal: "user-1",
    },
  });

  assert.equal(media.title, "ai-caps");
  assert.equal(media.status, "active");
});

/**
 * The allowlist stays an allowlist: widening it for AVIF must not turn it into "any image/*".
 * HEIC remains unsupported by the installed decoder; PDF is not image media.
 */
test("uploadMedia still rejects types outside the allowlist, with the exact operator-facing message", async () => {
  const { deps } = makeDeps();
  for (const contentType of ["image/heic", "application/pdf"]) {
    await assert.rejects(
      () =>
        uploadMedia({
          deps,
          input: {
            workspaceId: WORKSPACE_ID,
            bytes: bytesFrom("payload"),
            filename: "f.bin",
            contentType,
            createdByPrincipal: "user-1",
          },
        }),
      (err: unknown) => {
        assert.ok(err instanceof MediaValidationError);
        assert.equal(err.message, `content type '${contentType}' is not allowed for upload`);
        return true;
      }
    );
  }
});

// ---------------------------------------------------------------------------
// Slug/id collision (2026-09-07). A lowercase UUID matches the slug format pattern character for
// character, and this resolver used to try the slug FIRST — so one asset's slug could take over
// another asset's id and every `/m/{id}/…` URL already authored against it.
// ---------------------------------------------------------------------------

const UUID_SHAPED = "550e8400-e29b-41d4-a716-446655440000";

test("updateMediaMetadata rejects a UUID-shaped slug — it can only ever shadow an id", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "clip.mp4");

  await assert.rejects(
    () => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, slug: UUID_SHAPED } }),
    MediaValidationError
  );
});

test("updateMediaMetadata still accepts ordinary hex-and-dash slugs — only the exact UUID grouping is refused", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "clip.mp4");

  for (const slug of ["abc-123-def", "2026-09-07-launch-clip", "deadbeef", "550e8400-e29b-41d4-a716-44665544000"]) {
    const { media: updated } = await updateMediaMetadata({
      deps,
      input: { workspaceId: WORKSPACE_ID, id: media.id, slug },
    });
    assert.equal(updated.slug, slug);
  }
});

test("findMediaByIdOrSlug resolves the ID first — a row claiming another asset's id as its slug cannot hijack it", async () => {
  const { deps } = makeDeps();
  const { media: victim } = await uploadWithTitle(deps, "victim.png");
  const { media: attacker } = await uploadWithTitle(deps, "attacker.png");

  // Written straight through the repo, bypassing the write-path rule above: this is the row an
  // older code path or a direct DB edit could already have left behind.
  await deps.mediaRepo.save({ ...attacker, slug: victim.id, version: attacker.version + 1 });

  const resolved = await findMediaByIdOrSlug({ deps, input: { workspaceId: WORKSPACE_ID, idOrSlug: victim.id } });
  assert.equal(resolved?.id, victim.id, "an id must always resolve to the asset that owns it");
});

test("isValidMediaSlugFormat — exported so hosts can decide whether a stored value is safe to emit as a URL", () => {
  for (const slug of ["abc-123-def", "2026-09-07-launch-clip", "deadbeef", "a"]) {
    assert.equal(isValidMediaSlugFormat({ slug: slug }), true, `expected ${JSON.stringify(slug)} to be valid`);
  }
  for (const slug of ["..", "a/b", "A", "", UUID_SHAPED]) {
    assert.equal(isValidMediaSlugFormat({ slug: slug }), false, `expected ${JSON.stringify(slug)} to be invalid`);
  }
});

// ---------------------------------------------------------------------------
// S8 (web-high fix plan, 2026-09-24) — updateMediaMetadata must refuse a
// trashed row instead of silently editing it (generic entity-liveness guard).
// ---------------------------------------------------------------------------

test("updateMediaMetadata rejects a trashed row with ENTITY_IN_TRASH and leaves it unchanged", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      bytes: bytesFrom("photo"),
      filename: "photo.jpg",
      contentType: "image/jpeg",
      createdByPrincipal: "user-1",
    },
  });
  const { media: trashed } = await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });

  await assert.rejects(
    () => updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id, alt: "x" } }),
    (err: unknown) => {
      assert.equal(
        (err as Error).message,
        `ENTITY_IN_TRASH: media '${media.id}' is in the Trash. Restore it from the Trash before changing it.`
      );
      return true;
    }
  );

  const { media: stillTrashed } = await getMediaById({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  assert.equal(stillTrashed.version, trashed.version);
  assert.equal(stillTrashed.status, "trashed");
});


for (const contentType of ["audio/wav", "audio/mpeg", "audio/flac", "audio/mp4"]) {
  test(`mediawidget uploads accept ${contentType} through the existing media owner`, async () => {
    const { deps } = makeDeps();
    const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom(contentType), filename: "sound", contentType, createdByPrincipal: "user-1" } });
    assert.equal(media.status, "active");
    assert.equal((await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: media.id }))[0]?.transformName, "original");
  });
}

// Trash is a prerequisite, never evidence that current references are absent.
test('purge refuses referenced trashed media and leaves rows, renditions and blob active', async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom('referenced'), filename: 'photo.png', contentType: 'image/png', createdByPrincipal: 'owner' } });
  await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  deps.referenceCheck.findReferences = async () => ['post-1:bodyHtml', 'widget-1:config.items'];
  const input = { workspaceId: WORKSPACE_ID, id: media.id };
  await assert.rejects(purgeMedia({ deps, input }), (error: unknown) => {
    assert.ok(error instanceof MediaStillReferencedError);
    assert.deepEqual(error.referencing, ['post-1:bodyHtml', 'widget-1:config.items']);
    return true;
  });
  assert.equal((await deps.mediaRepo.findById(input))?.status, 'trashed');
  assert.equal((await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: media.id })).length, 1);
  assert.equal((await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 }))?.status, 'active');
});

test('a failing or absent reference checker refuses purge before removal', async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom('lookup-fails'), filename: 'photo.png', contentType: 'image/png', createdByPrincipal: 'owner' } });
  await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  const input = { workspaceId: WORKSPACE_ID, id: media.id };
  deps.referenceCheck.findReferences = async () => { throw new Error('reference store unavailable'); };
  await assert.rejects(purgeMedia({ deps, input }), /reference store unavailable/);
  assert.ok(await deps.mediaRepo.findById(input));
  const { referenceCheck: _omitted, ...withoutChecker } = deps;
  // @ts-expect-error untyped hosts must fail closed too.
  await assert.rejects(purgeMedia({ deps: withoutChecker, input }));
  assert.ok(await deps.mediaRepo.findById(input));
});

test("uploadMedia refuses an unknown kind and trims upload-time alt, caption and credit", async () => {
  const { deps } = makeDeps();
  const base = { workspaceId: WORKSPACE_ID, filename: "a.png", contentType: "image/png", bytes: bytesFrom("png"), createdByPrincipal: "owner" };
  await assert.rejects(uploadMedia({ deps, input: { ...base, kind: "video" as "media" } }), /invalid media kind/);
  const { media } = await uploadMedia({ deps, input: { ...base, alt: " Alt ", caption: " Cap ", credit: " Cred " } });
  assert.deepEqual([media.alt, media.caption, media.credit], ["Alt", "Cap", "Cred"]);
});

test("uploadMedia re-checks the size cap after SVG sanitizing changes the bytes", async () => {
  const { deps } = makeDeps();
  // The serializer escapes each raw ">" in text as "&gt;", so clean bytes can outgrow the upload.
  const svg = bytesFrom(`<svg xmlns="http://www.w3.org/2000/svg"><text>${">".repeat(50)}</text></svg>`);
  await assert.rejects(uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, filename: "a.svg", contentType: "image/svg+xml", bytes: svg, createdByPrincipal: "owner" } }, { maxUploadBytes: svg.byteLength }), /the limit is/);
});

test("updateMediaMetadata validates document titles and applies dimension, class and blank-title edits", async () => {
  const { deps } = makeDeps();
  const doc = (await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, filename: "notes.md", kind: "document", contentType: "text/markdown", bytes: bytesFrom("# Notes\n"), createdByPrincipal: "owner" } })).media;
  for (const title of ["   ", "x".repeat(241), "a/b", "a\u0001"]) {
    await assert.rejects(updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: doc.id, title } }), /document title must be/);
  }
  assert.equal((await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: doc.id, title: " Plan " } })).media.title, "Plan");
  const image = (await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, filename: "pic.png", contentType: "image/png", bytes: bytesFrom("png"), createdByPrincipal: "owner" } })).media;
  const sized = (await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: image.id, title: "   ", width: 10, height: 20, cssClass: " wide " } })).media;
  assert.deepEqual([sized.title, sized.width, sized.height, sized.cssClass], [image.title, 10, 20, "wide"]);
  const kept = (await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: image.id, alt: "x" } })).media;
  assert.deepEqual([kept.width, kept.height, kept.cssClass], [10, 20, "wide"]);
  const cleared = (await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: image.id, width: null, height: null, cssClass: null } })).media;
  assert.deepEqual([cleared.width, cleared.height, cleared.cssClass], [null, null, null]);
  assert.equal((await updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: image.id, cssClass: "  " } })).media.cssClass, null);
  await assert.rejects(updateMediaMetadata({ deps, input: { workspaceId: WORKSPACE_ID, id: image.id, width: 0 } }), MediaValidationError);
});

test("uploadMedia's size-cap message keeps one decimal for a cap that is not a whole number of MB", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: new Uint8Array(2 * 1024 * 1024), filename: "big.png", contentType: "image/png", createdByPrincipal: "user-1" } },
      { maxUploadBytes: 1.5 * 1024 * 1024 }),
    (error: unknown) => {
      assert.ok(error instanceof MediaValidationError);
      assert.equal(error.message, "That file is 2 MB; the limit is 1.5 MB.");
      return true;
    },
  );
});

test("uploadMedia titles an extension-only filename 'Untitled' rather than storing an empty title", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, ".png");
  assert.equal(media.title, "Untitled");
  assert.equal(media.slug, "untitled");
});

test("listMedia treats a legacy row with no kind as ordinary media, never as a document", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "legacy.png");
  const { kind: _kind, ...legacy } = media;
  await deps.mediaRepo.save({ ...legacy, id: "legacy-1", slug: "legacy-1" });
  const all = await listMedia({ deps, input: { workspaceId: WORKSPACE_ID } });
  assert.deepEqual(all.media.map(row => row.id).sort(), [media.id, "legacy-1"].sort());
  const documents = await listMedia({ deps, input: { workspaceId: WORKSPACE_ID, kind: "document" } });
  assert.deepEqual(documents.media, []);
});

test("trashMedia throws MediaNotFoundError for a missing id", async () => {
  const { deps } = makeDeps();
  await assert.rejects(trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: "missing" } }), (error: unknown) => {
    assert.ok(error instanceof MediaNotFoundError);
    assert.equal(error.message, "media 'missing' was not found");
    return true;
  });
});

test("rollbackUploadedMedia tombstones the blob stamped from the injected clock", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadWithTitle(deps, "rolled-back.png");
  const before = deps.clock.nowMs();
  await rollbackUploadedMedia({ deps, input: { workspaceId: WORKSPACE_ID, media } }, {});
  assert.equal(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: media.id }), null);
  const blob = await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 });
  assert.equal(blob?.status, "tombstoned");
  assert.equal(Date.parse(blob!.tombstonedAt!), before);
});

test('private uploads preserve privacy on their asset and retained blob through dedup and purge', async () => {
  const { deps } = makeDeps();
  const input = { workspaceId: WORKSPACE_ID, bytes: bytesFrom('private photo'), filename: 'visitor.png', contentType: 'image/png', createdByPrincipal: 'system', access: 'private' as const };
  const { media } = await uploadMedia({ deps, input });
  assert.equal(media.source.private, true);
  assert.equal((await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 }))!.documentOwned, true);
  await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  await purgeMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  assert.equal((await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 }))!.documentOwned, true);
});

test('purge and upload compensation journal exact rendition keys before removing their rows', async () => {
  for (const operation of ['purge', 'rollback'] as const) {
    const { deps } = makeDeps();
    const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom(operation), filename: 'photo.png', contentType: 'image/png', createdByPrincipal: 'owner' } });
    await deps.renditionRepo.save({ id: 'thumb', workspaceId: WORKSPACE_ID, assetId: media.id, transformName: 'thumb', version: 1, storageKey: 'exact-thumb', createdAt: 'now' });
    const original = (await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: media.id }))[0]!.storageKey;
    let journaled = false, inTransaction = false;
    const cleanupDeps = { ...deps,
      cleanupTransaction: async ({ work }: { work: () => Promise<void> }) => { inTransaction = true; try { await work(); } finally { inTransaction = false; } },
      cleanupJournal: async (input: MediaCleanupJournalInput) => {
        assert.equal(inTransaction, true);
        // The thumb row records no own digest, so it is reported unverified rather than journaled eligible.
        assert.deepEqual(input, { workspaceId: WORKSPACE_ID, mediaId: media.id, sha256: media.source.sha256, storageKeys: [original, 'exact-thumb'],
          ...(operation === 'rollback' ? { reason: 'upload-rollback' } : {}), renditions: [], unverifiedRenditionKeys: ['exact-thumb'] });
        assert.equal((await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: media.id })).length, 2);
        assert.ok(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: media.id }));
        journaled = true;
      },
    };
    if (operation === 'purge') {
      await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
      await purgeMedia({ deps: cleanupDeps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
    } else await rollbackUploadedMedia({ deps: cleanupDeps, input: { workspaceId: WORKSPACE_ID, media } });
    assert.equal(journaled, true);
    assert.equal(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: media.id }), null);
    assert.deepEqual(await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: media.id }), []);
  }
});

test('a failed cleanup journal preserves media and rendition identities for retry', async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom('journal-failure'), filename: 'photo.png', contentType: 'image/png', createdByPrincipal: 'owner' } });
  await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
  await assert.rejects(purgeMedia({ deps: { ...deps, cleanupJournal: async () => { throw new Error('journal unavailable'); } }, input: { workspaceId: WORKSPACE_ID, id: media.id } }), /journal unavailable/);
  assert.equal((await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: media.id }))!.status, 'trashed');
  assert.equal((await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: media.id })).length, 1);
  assert.equal((await deps.blobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: media.source.sha256 }))!.status, 'active');
});

/** G7-9: a WebVTT captions file is accepted as its own media asset (the sibling a video's captions
 *  reference points at), stored on the original-byte path like audio. */
test("uploadMedia accepts text/vtt captions", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom("WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n"), filename: "clip-en.vtt", contentType: "text/vtt", createdByPrincipal: "user-1" },
  });
  assert.equal(media.title, "clip-en");
  assert.equal(media.status, "active");
});

function stagedFixture() {
  const bytes = isoBmffVideoBytes("isom");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const openChunks = vi.fn<Parameters<typeof uploadStagedVideo>[0]["input"]["staged"]["openChunks"]>(async function* () {
    yield bytes.subarray(0, 8);
    yield bytes.subarray(8);
  });
  return { workspaceId: WORKSPACE_ID, filename: "Trip.mp4", contentType: "video/mp4", createdByPrincipal: "editor",
    staged: { path: "/staging/stream.mp4", root: "/staging", contentType: "video/mp4", byteLength: bytes.byteLength, sha256, openChunks }, bytes };
}

test("staged video commits streamed bytes and an original rendition once per digest, while creating distinct assets", async () => {
  const { deps } = makeDeps();
  const { bytes, ...input } = stagedFixture();
  type Writer = NonNullable<Awaited<ReturnType<NonNullable<BlobStorePort["resolveStagedWriter"]>>>>;
  const writer = vi.fn<Writer>(async ({ workspaceId, sha256, byteLength, openChunks }, options = {}) => {
    const chunks = [];
    for await (const chunk of openChunks({}, options)) chunks.push(chunk);
    const streamed = Buffer.concat(chunks);
    if (streamed.byteLength !== byteLength) throw new Error("unexpected staged length");
    return deps.blobStore.put({ workspaceId, sha256, bytes: streamed });
  });
  const resolveStagedWriter = vi.fn<NonNullable<BlobStorePort["resolveStagedWriter"]>>(async () => writer);
  const ports = { ...deps, blobStore: Object.assign(deps.blobStore, { resolveStagedWriter }) };
  const signal = new AbortController().signal;
  const first = await uploadStagedVideo({ deps: ports, input }, { signal });
  const second = await uploadStagedVideo({ deps: ports, input: { ...input, filename: "Trip copy.mp4" } });
  const { byteLength, sha256, openChunks } = input.staged;
  assert.deepEqual(resolveStagedWriter.mock.calls, [[{}, { signal }], [{}, {}]]);
  assert.deepEqual(writer.mock.calls, [[{ workspaceId: WORKSPACE_ID, sha256, byteLength, openChunks }, { signal }]]);
  assert.deepEqual(openChunks.mock.calls, [[{}, { signal }]]);
  assert.notEqual(first.media.id, second.media.id);
  assert.deepEqual(second.media.source, { ...first.media.source });
  const [rendition] = await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: first.media.id });
  assert.deepEqual({ name: rendition?.transformName, version: rendition?.version, sha256: rendition?.sha256 }, { name: "original", version: 1, sha256 });
  assert.deepEqual(await deps.blobStore.get({ storageKey: rendition!.storageKey }), bytes);
  assert.equal((await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: second.media.id }))?.title, "Trip copy");
});

test("staged video refuses mismatches, invalid lengths, unsupported storage and cancellation without owning bytes", async () => {
  const { deps } = makeDeps();
  const { bytes: _, ...input } = stagedFixture();
  for (const staged of [{ ...input.staged, contentType: "video/quicktime" }, { ...input.staged, contentType: "image/png" }]) {
    await assert.rejects(uploadStagedVideo({ deps, input: { ...input, staged } }), error => error instanceof MediaValidationError && error.message === "staged import must contain a video");
  }
  for (const byteLength of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(uploadStagedVideo({ deps, input: { ...input, staged: { ...input.staged, byteLength } } }),
      error => error instanceof MediaValidationError && error.message === "staged video length is invalid");
  }
  await assert.rejects(uploadStagedVideo({ deps, input }), error => error instanceof MediaValidationError && error.message === "Staged video storage is unavailable on this adapter.");
  const controller = new AbortController();
  const refusal = new Error("staged import was cancelled");
  const writer = vi.fn(async () => { throw new Error("the aborted stream must not open"); });
  const blobStore = Object.assign(deps.blobStore, { resolveStagedWriter: async () => { controller.abort(refusal); return writer; } });
  await assert.rejects(uploadStagedVideo({ deps: { ...deps, blobStore }, input }, { signal: controller.signal }),
    error => error === refusal);
  assert.deepEqual(writer.mock.calls, []);
  assert.deepEqual(input.staged.openChunks.mock.calls, []);
  assert.deepEqual(await deps.mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);
  assert.deepEqual(await deps.blobRepo.list({ workspaceId: WORKSPACE_ID }), []);
});

// --- Gap fill (cloud A3-4) ---

// Mutation: drop `?? passthrough` (the original object would then be journaled as a rendition of itself).
test("a purge whose blob row is already gone takes the original key from the passthrough rendition, else journals every rendition", async () => {
  for (const keepPassthrough of [true, false]) {
    const { deps } = makeDeps();
    const { media } = await uploadMedia({ deps, input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom(`orphan-${keepPassthrough}`), filename: 'photo.png', contentType: 'image/png', createdByPrincipal: 'owner' } });
    const [passthrough] = await deps.renditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: media.id });
    assert.equal(passthrough?.transformName, 'original');
    assert.equal(passthrough?.sha256, media.source.sha256);
    const renditionRepo = new InMemoryAssetRenditionRepo({});
    if (keepPassthrough) await renditionRepo.save(passthrough!);
    await renditionRepo.save({ id: 'thumb', workspaceId: WORKSPACE_ID, assetId: media.id, transformName: 'thumb', version: 1, storageKey: 'exact-thumb', createdAt: 'now' });
    await trashMedia({ deps, input: { workspaceId: WORKSPACE_ID, id: media.id } });
    const journaled: MediaCleanupJournalInput[] = [];
    // An empty blob repo stands in for a destination whose asset_blobs row was already removed.
    await purgeMedia({ deps: { ...deps, renditionRepo, blobRepo: new InMemoryAssetBlobRepo({}),
      cleanupJournal: async (input: MediaCleanupJournalInput) => { journaled.push(input); } }, input: { workspaceId: WORKSPACE_ID, id: media.id } });
    assert.deepEqual(journaled, [{ workspaceId: WORKSPACE_ID, mediaId: media.id, sha256: media.source.sha256,
      storageKeys: keepPassthrough ? [passthrough!.storageKey, 'exact-thumb'] : ['exact-thumb'],
      renditions: [], unverifiedRenditionKeys: ['exact-thumb'] }]);
    assert.equal(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: media.id }), null);
  }
});

// Mutation: always pass `{ signal: optional.signal }` to the staged writer (a signal-less upload would forward `{ signal: undefined }`).
test("a staged video uploaded without a signal hands the writer an empty options object", async () => {
  const { deps } = makeDeps();
  const { bytes, ...input } = stagedFixture();
  const options: unknown[] = [];
  const blobStore = Object.assign(deps.blobStore, { resolveStagedWriter: async () =>
    async ({ workspaceId, sha256 }: { workspaceId: string; sha256: string }, opts: unknown = 'missing') => {
      options.push(opts);
      return deps.blobStore.put({ workspaceId, sha256, bytes });
    } });
  const { media } = await uploadStagedVideo({ deps: { ...deps, blobStore }, input });
  assert.deepEqual(options, [{}]);
  assert.equal(Object.keys(options[0] as object).length, 0);
  assert.equal(media.source.sha256, input.staged.sha256);
});

/**
 * Q-TB01-21: the edit is read, validated (the slug check awaits the repo) and then written. A caption
 * edit that lands inside that window must survive: the write is a compare-and-set on the read
 * version, and a miss re-reads and re-applies this call's own fields on top of the newer row.
 */
test("updateMediaMetadata keeps a caption edit that lands between its read and its save", async () => {
  const { deps } = makeDeps();
  const { media } = await uploadMedia({
    deps,
    input: { workspaceId: WORKSPACE_ID, bytes: bytesFrom("photo"), filename: "photo.jpg", contentType: "image/jpeg", createdByPrincipal: "user-1" },
  });
  const repo = deps.mediaRepo;
  let raced = false;
  const racingRepo = Object.assign(Object.create(repo) as InMemoryMediaRepo, {
    findBySlug: async (required: { workspaceId: string; slug: string }) => {
      if (!raced) {
        raced = true;
        await updateMediaMetadata({ deps: { clock: deps.clock, mediaRepo: repo }, input: { workspaceId: WORKSPACE_ID, id: media.id, caption: "Concurrent caption" } });
      }
      return repo.findBySlug(required);
    },
  });

  const { media: renamed } = await updateMediaMetadata({ deps: { clock: deps.clock, mediaRepo: racingRepo }, input: { workspaceId: WORKSPACE_ID, id: media.id, slug: "renamed-photo" } });

  assert.equal(raced, true);
  const stored = await repo.findById({ workspaceId: WORKSPACE_ID, id: media.id });
  assert.deepEqual(
    { slug: stored?.slug, caption: stored?.caption, version: stored?.version },
    { slug: "renamed-photo", caption: "Concurrent caption", version: 3 },
  );
  assert.deepEqual(renamed, stored);
});

test("preserves an uploaded focal point through metadata-only edits and clears it explicitly", async () => {
  const { deps } = makeDeps();
  const input = {
    workspaceId: WORKSPACE_ID, filename: "flower.png", contentType: "image/png",
    bytes: Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de", "hex"),
    createdByPrincipal: "editor", focalPoint: { x: 0.25, y: 0.75 },
  };
  const { media: uploaded } = await uploadMedia({ deps, input });
  assert.deepEqual(uploaded.focalPoint, input.focalPoint);
  const target = { workspaceId: WORKSPACE_ID, id: uploaded.id };
  const { media: renamed } = await updateMediaMetadata({ deps, input: { ...target, title: "A flower" } });
  assert.deepEqual(renamed.focalPoint, input.focalPoint);
  const { media: cleared } = await updateMediaMetadata({ deps, input: { ...target, focalPoint: null } });
  assert.equal(cleared.focalPoint, null);
  assert.equal(cleared.version, renamed.version + 1);
  assert.equal(cleared.source.sha256, uploaded.source.sha256);
});

test("rejects a focal point on non-image bytes before creating an asset or blob", async () => {
  const { deps } = makeDeps();
  await assert.rejects(uploadMedia({ deps, input: {
    workspaceId: WORKSPACE_ID, filename: "file.png", contentType: "image/png", bytes: bytesFrom("not image bytes"),
    createdByPrincipal: "editor", focalPoint: { x: 0, y: 1 },
  } }), /Focal points are available for images/);
  assert.deepEqual(await deps.mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);
  assert.deepEqual(await deps.blobRepo.list({ workspaceId: WORKSPACE_ID }), []);
});
