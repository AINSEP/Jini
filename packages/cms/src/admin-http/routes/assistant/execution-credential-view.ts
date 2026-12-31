import { err, ok, validationError, type Result } from "@jini-ai/core/contracts/server";

export type CredentialSelection = { providerId?: string };

export function credentialSelection({ query }: { query: Record<string, unknown> }): Result<CredentialSelection> {
  const providerId = query.providerId;
  if (providerId === undefined) return ok({ value: {} });
  if (typeof providerId !== "string" || !providerId.trim()) {
    return err({ error: validationError({ message: "Expected one nonempty providerId." }) });
  }
  return ok({ value: { providerId } });
}

const fields = ["isSet", "masked", "protocol", "providerId", "baseUrl", "model", "maxTokens", "updatedAt"];

/** Project the public AdminExecutionCredential fields even if a store returns its internal row. */
export function credentialView(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const data = Object.fromEntries(Object.entries(value).filter(([field, item]) =>
    fields.includes(field) && (item === null || ["string", "boolean", "number"].includes(typeof item))));
  if ("tokenHint" in value) data.tokenHint = tokenHint(value.tokenHint);
  return data;
}

function tokenHint(value: unknown) {
  if (!value || typeof value !== "object" || !("length" in value) || typeof value.length !== "number") return null;
  const last4 = "last4" in value && typeof value.last4 === "string" ? value.last4.slice(-4) : null;
  return { length: value.length, last4 };
}
