import { expect, test, vi } from "vitest";
import { updateMediaMetadata } from "../media-service.js";
import { InMemoryMediaRepo } from "../repo.memory.js";
import { MediaConflictError, MediaValidationError, MediaVersionConflictError, type MediaRecord } from "../types.js";

function fixture() {
  const media: MediaRecord = {
    id: "photo", workspaceId: "site", slug: "garden", title: "Garden", alt: "Alt text", caption: "Editorial caption",
    credit: "Editorial credit", createdBy: "owner", source: { sha256: "image-hash", provenance: { kind: "generated", model: "model", provider: "provider" } },
    status: "active", version: 7, createdAt: "2026-11-25", updatedAt: "2026-11-25",
    width: null, height: null, cssClass: null, htmlAttributes: null,
  };
  const mediaRepo = new InMemoryMediaRepo({}, { initialRows: [media] });
  const deps = { mediaRepo, clock: { nowMs: () => Date.parse("2026-11-29T00:00:00Z") } };
  const input = { workspaceId: media.workspaceId, id: media.id };
  return { deps, media, input };
}

test.each(["Human description", ""])("a stale observed version preserves a newer description %j and every other field", async description => {
  const { deps, media, input } = fixture();
  const current = (await updateMediaMetadata({ deps, input: { ...input, description } })).media;
  const before = structuredClone(current);
  const save = vi.spyOn(deps.mediaRepo, "save");
  const saveIfVersion = vi.spyOn(deps.mediaRepo, "saveIfVersion");
  const pending = updateMediaMetadata({ deps, input: { ...input, expectedVersion: media.version, description: "Assistant guess", caption: "Overwrite" } });
  await expect(pending).rejects.toBeInstanceOf(MediaVersionConflictError);
  await expect(pending).rejects.toBeInstanceOf(MediaConflictError);
  await expect(pending).rejects.toThrow(/changed.*read.*inspect.*Nothing.*saved/i);
  expect(save.mock.calls).toEqual([]);
  expect(saveIfVersion.mock.calls).toEqual([]);
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(before);
});

test.each(["", "A path through roses"])("a matching observed version saves %j without changing identity or provenance", async description => {
  const { deps, media, input } = fixture();
  const { media: saved } = await updateMediaMetadata({ deps, input: { ...input, expectedVersion: media.version, description } });
  expect(saved).toStrictEqual({ ...media, description, version: 8, updatedAt: "2026-11-29T00:00:00.000Z" });
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(saved);
});

test("empty and unchanged metadata patches preserve the full record without saving", async () => {
  const { deps, media, input } = fixture();
  const save = vi.spyOn(deps.mediaRepo, "saveIfVersion");
  const basis = { ...input, expectedVersion: media.version };
  for (const patch of [{}, { description: undefined }, { title: `  ${media.title}  ` }]) {
    const result = await updateMediaMetadata({ deps, input: { ...basis, ...patch } });
    expect(result.media).toStrictEqual(media);
  }
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(media);
  expect(save).not.toHaveBeenCalled();
});

test("a matching slug cannot hide a concurrent change during validation", async () => {
  const { deps, media, input } = fixture();
  const winner = { ...media, version: 8, slug: "another-garden" };
  vi.spyOn(deps.mediaRepo, "findBySlug").mockImplementationOnce(async () => {
    await deps.mediaRepo.save(winner);
    return null;
  });
  const save = vi.spyOn(deps.mediaRepo, "saveIfVersion");
  const pending = updateMediaMetadata({ deps, input: { ...input, slug: media.slug, expectedVersion: media.version } });
  await expect(pending).rejects.toBeInstanceOf(MediaVersionConflictError);
  await expect(pending).rejects.toMatchObject({ currentVersion: 8 });
  expect(save).not.toHaveBeenCalled();
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(winner);
});

test("an unguarded edit retries if the slug changed during validation", async () => {
  const { deps, media, input } = fixture();
  vi.spyOn(deps.mediaRepo, "findBySlug").mockImplementationOnce(async () => {
    await deps.mediaRepo.save({ ...media, version: 8, slug: "another-garden", title: "New title" });
    return null;
  });
  const saved = await updateMediaMetadata({ deps, input: { ...input, slug: media.slug } });
  expect(saved.media).toMatchObject({ version: 9, slug: media.slug, title: "New title" });
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(saved.media);
});

test("an explicit default caption label keeps a legacy track's version", async () => {
  const { deps, media, input } = fixture();
  const captions = { assetId: "track", srclang: "en" };
  const video = { ...media, captions };
  const track = { ...media, id: "track", slug: "track", source: { ...media.source, sha256: "caption-hash" } };
  const mediaRepo = new InMemoryMediaRepo({}, { initialRows: [video, track] });
  const readContentType = async ({ sha256 }: { sha256: string }) => sha256 === video.source.sha256 ? "video/mp4" : "text/vtt";
  const result = await updateMediaMetadata({
    deps: { ...deps, mediaRepo, readContentType },
    input: { ...input, expectedVersion: video.version, captions: { ...captions, label: null } },
  });
  expect(result.media).toStrictEqual(video);
  expect(await mediaRepo.findById(input)).toStrictEqual(video);
});

test.each([
  { change: "human description", patch: { description: "Human edit during inspection" } },
  { change: "explicit clear", patch: { description: "" } },
  { change: "file replacement", patch: { source: { sha256: "replacement-hash", provenance: { kind: "upload" as const } } } },
])("an intervening $change refuses a conditional write without rebasing it", async ({ patch }) => {
  const { deps, media, input } = fixture();
  const save = deps.mediaRepo.saveIfVersion.bind(deps.mediaRepo);
  const current = { ...media, ...patch, version: 8 };
  const conditional = vi.spyOn(deps.mediaRepo, "saveIfVersion").mockImplementationOnce(async required => {
    await deps.mediaRepo.save(current);
    return save(required);
  });
  const read = vi.spyOn(deps.mediaRepo, "findById");
  const pending = updateMediaMetadata({ deps, input: { ...input, expectedVersion: 7, description: "Assistant replacement" } });
  await expect(pending).rejects.toBeInstanceOf(MediaVersionConflictError);
  await expect(pending).rejects.toMatchObject({ currentVersion: 8 });
  expect(conditional.mock.calls).toHaveLength(1);
  expect(conditional.mock.calls[0]?.[0].ifVersion).toBe(7);
  // One read for the edit, one after the refusal to report the stored version.
  expect(read.mock.calls).toHaveLength(2);
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(current);
});

test("a conditional update cannot resurrect a row deleted after the read", async () => {
  const { deps, input } = fixture();
  const save = deps.mediaRepo.saveIfVersion.bind(deps.mediaRepo);
  const conditional = vi.spyOn(deps.mediaRepo, "saveIfVersion").mockImplementationOnce(async required => {
    await deps.mediaRepo.remove(input);
    return save(required);
  });
  await expect(updateMediaMetadata({ deps, input: { ...input, expectedVersion: 7, description: "Assistant description" } }))
    .rejects.toBeInstanceOf(MediaVersionConflictError);
  expect(conditional.mock.calls).toHaveLength(1);
  expect(await deps.mediaRepo.findById(input)).toBeNull();
});

test.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("invalid observed version %j cannot write metadata", async expectedVersion => {
  const { deps, media, input } = fixture();
  const save = vi.spyOn(deps.mediaRepo, "saveIfVersion");
  const pending = updateMediaMetadata({ deps, input: { ...input, expectedVersion, description: "Unreviewed" } });
  await expect(pending).rejects.toBeInstanceOf(MediaValidationError);
  await expect(pending).rejects.toThrow(/expectedVersion must be a positive safe integer/);
  expect(save.mock.calls).toEqual([]);
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(media);
});

test("a future observed version is a conflict rather than permission to overwrite", async () => {
  const { deps, media, input } = fixture();
  await expect(updateMediaMetadata({ deps, input: { ...input, expectedVersion: 8, description: "Unreviewed" } }))
    .rejects.toBeInstanceOf(MediaVersionConflictError);
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(media);
});

test("three concurrent metadata edits exhaust the retry budget without overwriting the winner", async () => {
  const { deps, media, input } = fixture();
  const compareAndSet = deps.mediaRepo.saveIfVersion.bind(deps.mediaRepo);
  const attempted: number[] = [];
  // Model a competing writer winning each transaction, using the real repo's CAS to refuse ours.
  const mediaRepo = {
    findById: deps.mediaRepo.findById.bind(deps.mediaRepo), findBySlug: deps.mediaRepo.findBySlug.bind(deps.mediaRepo),
    list: deps.mediaRepo.list.bind(deps.mediaRepo), save: deps.mediaRepo.save.bind(deps.mediaRepo), remove: deps.mediaRepo.remove.bind(deps.mediaRepo),
    saveIfVersion: async (request: Parameters<typeof compareAndSet>[0]) => {
      attempted.push(request.ifVersion);
      await deps.mediaRepo.save({ ...media, version: request.ifVersion + 1, caption: `Concurrent edit ${attempted.length}` });
      return compareAndSet(request);
    },
  };
  const pending = updateMediaMetadata({ deps: { ...deps, mediaRepo }, input: { ...input, caption: "My edit" } });
  await expect(pending).rejects.toBeInstanceOf(MediaConflictError);
  await expect(pending).rejects.toThrow("media 'photo' kept changing; re-read it and retry");
  expect(attempted).toEqual([7, 8, 9]);
  expect(await deps.mediaRepo.findById(input)).toStrictEqual({ ...media, version: 10, caption: "Concurrent edit 3" });
});
