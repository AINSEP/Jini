import type { SKILL_UPLOAD_LIMIT_MESSAGE } from "../screens/skills/skill-upload-limits.js";

/** Share the error identity with confirmation views without loading file upload mechanics. */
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

