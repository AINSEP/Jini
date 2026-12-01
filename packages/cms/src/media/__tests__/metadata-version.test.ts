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

test.each([undefined, "", "A path through roses"])("a matching observed version saves %j without changing identity or provenance", async description => {
  const { deps, media, input } = fixture();
  const { media: saved } = await updateMediaMetadata({ deps, input: { ...input, expectedVersion: media.version, description } });
  expect(saved).toStrictEqual({ ...media, ...(description === undefined ? {} : { description }), version: 8, updatedAt: "2026-11-29T00:00:00.000Z" });
  expect(await deps.mediaRepo.findById(input)).toStrictEqual(saved);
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
  await expect(updateMediaMetadata({ deps, input: { ...input, expectedVersion: 7, description: "Assistant replacement" } }))
    .rejects.toBeInstanceOf(MediaVersionConflictError);
  expect(conditional.mock.calls).toHaveLength(1);
  expect(conditional.mock.calls[0]?.[0].ifVersion).toBe(7);
  expect(read.mock.calls).toHaveLength(1);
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

test("an unversioned metadata edit stops after three lost comparisons and preserves the competing edits", async () => {
  const { deps, media, input } = fixture();
  const save = deps.mediaRepo.saveIfVersion.bind(deps.mediaRepo);
  let races = 0;
  const conditional = vi.spyOn(deps.mediaRepo, "saveIfVersion").mockImplementation(async required => {
    races += 1;
    await deps.mediaRepo.save({ ...media, caption: `Human edit ${races}`, version: required.ifVersion + 1 });
    return save(required);
  });
  try {
    const pending = updateMediaMetadata({ deps, input: { ...input, description: "Assistant description" } });
    await expect(pending).rejects.toBeInstanceOf(MediaConflictError);
    await expect(pending).rejects.toThrow("media 'photo' kept changing; re-read it and retry");
    expect(conditional.mock.calls.map(([request]) => ({ ifVersion: request.ifVersion, description: request.record.description })))
      .toEqual([{ ifVersion: 7, description: "Assistant description" }, { ifVersion: 8, description: "Assistant description" }, { ifVersion: 9, description: "Assistant description" }]);
    expect(await deps.mediaRepo.findById(input)).toStrictEqual({ ...media, caption: "Human edit 3", version: 10 });
  } finally { conditional.mockRestore(); }
});

test("an unversioned metadata edit can succeed on its third and final comparison", async () => {
  const { deps, media, input } = fixture();
  const save = deps.mediaRepo.saveIfVersion.bind(deps.mediaRepo);
  let attempts = 0;
  const conditional = vi.spyOn(deps.mediaRepo, "saveIfVersion").mockImplementation(async required => {
    attempts += 1;
    if (attempts < 3) await deps.mediaRepo.save({ ...media, caption: `Human edit ${attempts}`, version: required.ifVersion + 1 });
    return save(required);
  });
  try {
    const result = await updateMediaMetadata({ deps, input: { ...input, description: "Assistant description" } });
    const expected = { ...media, caption: "Human edit 2", description: "Assistant description", version: 10, updatedAt: "2026-11-29T00:00:00.000Z" };
    expect(result).toStrictEqual({ media: expected });
    expect(conditional.mock.calls.map(([request]) => request.ifVersion)).toEqual([7, 8, 9]);
    expect(await deps.mediaRepo.findById(input)).toStrictEqual(expected);
  } finally { conditional.mockRestore(); }
});
