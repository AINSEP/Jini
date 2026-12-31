const metadata = ["isSet", "protocol", "providerId", "baseUrl", "model", "maxTokens", "updatedAt"];

/** Keep the nullable mask slot for clients without disclosing any part of a stored key. */
export function executionStatus(row: unknown) {
  if (!row || typeof row !== "object") return null;
  const entries = Object.entries(row).filter(([field, value]) =>
    metadata.includes(field) && (value === null || ["string", "boolean", "number"].includes(typeof value)));
  return { ...Object.fromEntries(entries), masked: null };
}
