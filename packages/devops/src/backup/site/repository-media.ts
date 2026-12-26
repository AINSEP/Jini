import { createHash } from "node:crypto";
import { SiteShareRefusal } from "./share-refusal.js";
import type { PlannedDiskFile, ReadPlannedFileResult, SiteBackupSources } from "./sources.js";

interface RepositoryMediaObject {
  readonly storageKey: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface RepositoryMediaSource {
  list(): Promise<readonly RepositoryMediaObject[]>;
  /** The host enforces the expected size at the read boundary. */
  read(object: RepositoryMediaObject): Promise<Buffer | null>;
}

interface PlannedObject {
  readonly path: string;
  readonly scope: "media";
  readonly bytes: number;
  readonly readObject: () => Promise<ReadPlannedFileResult>;
}

export type RepositoryBackupFile = PlannedDiskFile | PlannedObject;

function isUploadKey(key: string): boolean {
  const segments = key.split("/");
  return segments[0]?.toLowerCase() !== "chat-attachments" && segments.every(segment =>
    segment !== "" && segment !== "." && segment !== ".." && segment.toLowerCase() !== ".git" &&
    !/[\\:\u0000-\u001f\u007f]/u.test(segment));
}

function plannedObject(source: RepositoryMediaSource, input: RepositoryMediaObject): PlannedObject {
  const object = { ...input };
  const path = `uploads/${object.storageKey}`;
  if (!isUploadKey(object.storageKey) || !Number.isSafeInteger(object.bytes) || object.bytes < 0 ||
      !/^[a-f0-9]{64}$/u.test(object.sha256)) {
    throw new SiteShareRefusal({ code: "INVALID_MEDIA", message: "A media object has invalid backup metadata." });
  }
  return {
    path, scope: "media", bytes: object.bytes,
    async readObject() {
      const bytes = await source.read(object);
      // Planning and push must see the same bytes even if the object changed between the two reads.
      if (bytes?.length === object.bytes && createHash("sha256").update(bytes).digest("hex") === object.sha256) {
        return { ok: true, bytes };
      }
      return { ok: false, message: `'${path}' changed since the plan was made. Plan the backup again.` };
    },
  };
}

export async function planRepositoryMedia(sources: Pick<SiteBackupSources, "repositoryMedia" | "mediaUploadsDir" | "isMediaRemote">): Promise<PlannedObject[] | undefined> {
  const source = sources.repositoryMedia;
  if (!source || (sources.mediaUploadsDir !== null && !await sources.isMediaRemote?.())) return undefined;
  const byPath = new Map<string, PlannedObject>();
  for (const input of await source.list()) {
    const object = plannedObject(source, input);
    if (byPath.has(object.path)) throw new SiteShareRefusal({ code: "INVALID_MEDIA", message: "Media objects have duplicate backup paths." });
    byPath.set(object.path, object);
  }
  return [...byPath.values()].sort((a, b) => Number(a.path > b.path) - Number(a.path < b.path));
}

export function readRepositoryFile(
  file: RepositoryBackupFile,
  readDisk: (file: PlannedDiskFile) => Promise<ReadPlannedFileResult>,
): Promise<ReadPlannedFileResult> {
  return "readObject" in file ? file.readObject() : readDisk(file);
}
