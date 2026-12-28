import { readMediaFocalPoint } from "../core/value-readers.js";
import { MediaValidationError, type MediaFocalPoint } from "./types.js";

/** A missing field preserves the existing point and null explicitly clears it. */
export function parseMediaFocalPoint(value: unknown): MediaFocalPoint | null | undefined {
  // Preserve the distinction between an omitted field and an explicit edit.
  if (value == null) return value;
  const point = readMediaFocalPoint(value);
  // Reject malformed edits before saving any other upload or metadata fields.
  if (!point) throw new MediaValidationError({ message: "Focal point requires x and y coordinates between 0 and 1." });
  return point;
}

export function assertFocalPointImage(point: MediaFocalPoint | null | undefined, contentType: string | null | undefined): void {
  // A document or video has no image placement to adjust.
  if (point && !contentType?.startsWith("image/")) {
    throw new MediaValidationError({ message: "Focal points are available for images." });
  }
}
