/** A missing/null string is a clear or omitted field; supplied values retain their exact label. */
export function boundedStringRefusal({ value, fieldLabel, maxLength }: {
  value: unknown; fieldLabel: string; maxLength: number;
}): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return `${fieldLabel} must be a string`;
  return value.length > maxLength ? `${fieldLabel} must be at most ${maxLength} characters` : null;
}
