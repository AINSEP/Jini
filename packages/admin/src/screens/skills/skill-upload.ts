import type { SkillInstallPayload } from "@jini-ai/core/contracts/site/skill-install";
import { MAX_SKILL_BYTES, MAX_SKILL_FILES, SKILL_UPLOAD_LIMIT_MESSAGE } from "./skill-upload-limits.js";

/** Only these local validation/read keys may bypass the host's private-error fallback. */
type SkillUploadMessageKey =
  | typeof SKILL_UPLOAD_LIMIT_MESSAGE
  | "Choose a skill folder, ZIP, or SKILL.md."
  | "Skill upload has no first file."
  | "Could not read skill files.";

/** Keeps the browser cause for details while selecting fixed, translatable guidance. */
export class SkillUploadFailure extends Error {
  readonly messageKey: SkillUploadMessageKey;

  constructor({ messageKey, cause }: { messageKey: SkillUploadMessageKey; cause?: unknown }, _optional = {}) {
    super(messageKey, { cause });
    this.name = "SkillUploadFailure";
    this.messageKey = messageKey;
  }
}

async function base64({ file }: { file: File }, _optional = {}) {
  const buffer = await file.arrayBuffer().catch((cause: unknown) => {
    throw new SkillUploadFailure({ messageKey: "Could not read skill files.", cause });
  });
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  return btoa(chunks.join(""));
}

function firstUploadFile({ files }: { files: readonly File[] }, _optional = {}): File {
  if (!files.length || files.length > MAX_SKILL_FILES || files.reduce((n, f) => n + f.size, 0) > MAX_SKILL_BYTES) throw new SkillUploadFailure({ messageKey: SKILL_UPLOAD_LIMIT_MESSAGE });
  const firstFile = files[0];
  if (!firstFile) throw new SkillUploadFailure({ messageKey: "Skill upload has no first file." });
  return firstFile;
}

function uploadFilePath({ file, path }: { file: File; path: string | undefined }, _optional = {}): string {
  return path ?? ((file as File & { relativePath?: string }).relativePath || file.webkitRelativePath || file.name);
}

/** The picker and chat drops use identical byte encoding and preserve folder-relative paths. */
export async function prepareSkillUpload({ files }: { files: readonly File[] }, { paths }: { paths?: readonly string[] } = {}): Promise<SkillInstallPayload> {
  const firstFile = firstUploadFile({ files });
  if (files.length === 1 && firstFile.name.toLowerCase().endsWith(".zip")) return { archiveBase64: await base64({ file: firstFile }) };
  if (!files.some(f => f.name === "SKILL.md")) throw new SkillUploadFailure({ messageKey: "Choose a skill folder, ZIP, or SKILL.md." });
  return { files: await Promise.all(files.map(async (file, index) => ({ path: uploadFilePath({ file, path: paths?.[index] }), contentBase64: await base64({ file }) }))) };
}
