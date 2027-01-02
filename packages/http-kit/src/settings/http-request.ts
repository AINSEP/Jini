import type { Request, Response } from "express";
import { SETTINGS_UNAVAILABLE_MESSAGE, type SettingScope } from "@jini-ai/core/settings";
import type { SettingsHttpOptions, SettingsHttpRequired } from "./contracts.js";
import { recordSettingsFailure, respondToMappedSettingsError, SETTINGS_REQUEST_FAILED, type SettingsErrorMapping } from "./shared.js";

/**
 * @file Request-level steps of the settings HTTP registrar (`http.ts`): the
 * authentication gate, the failure envelope and value-write body parsing.
 * Pure or response-only; no service, authorization or storage effects.
 */

export const SETTING_SCOPES: readonly string[] = ["global", "workspace", "user"];
export function unauthenticated(res: Response): void {
  res.status(401).json({ error: "unauthenticated", code: "UNAUTHENTICATED" });
}
/** A successful anonymous lookup returns null. Infrastructure faults propagate to the request boundary. */
export async function resolvePrincipal(
  required: Pick<SettingsHttpRequired, "ready" | "principalResolver">, context: { request: Request; response: Response },
): Promise<{ id: string } | null> {
  await required.ready;
  return required.principalResolver(context);
}

/** Write the safe settings envelope or close a response that has already started. */
export function failRequest(
  required: { response: Response; error: unknown; mappings: readonly SettingsErrorMapping[]; unavailable?: boolean },
  optional: SettingsHttpOptions = {},
): void {
  const { response, error, unavailable } = required;
  if (!response.headersSent && respondToMappedSettingsError(required)) return;
  const requestId = recordSettingsFailure({
    error, operation: "settings-request", step: unavailable ? "Resolve settings principal" : "Handle settings request",
  }, optional);
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) { response.end(); return; }
  const { status, message, code } = unavailable
    ? { status: 503, message: SETTINGS_UNAVAILABLE_MESSAGE, code: "UNAVAILABLE" }
    : { status: 500, message: SETTINGS_REQUEST_FAILED, code: "INTERNAL_ERROR" };
  response.status(status).json({
    error: message, code,
    ...(requestId === undefined ? {} : { requestId }),
  });
}
export type ValueMutationOperation = "set" | "clear";
export const VALUE_MUTATION_REQUIRED: Record<ValueMutationOperation, string> = {
  set: "namespace, key, scope (global|workspace|user), and valueJson are required",
  clear: "namespace, key, and scope (global|workspace|user) are required",
};
/** The fields a value write needs, or null when one is missing or the scope is unknown. Pure, O(1). */
export function readValueMutation(
  { body, operation }: { body: Record<string, unknown>; operation: ValueMutationOperation },
  _optional: Record<string, never> = {},
): { namespace: string; key: string; scope: SettingScope } | null {
  const namespace = String(body.namespace ?? "");
  const key = String(body.key ?? "");
  const scope = body.scope as SettingScope;
  const hasValue = operation === "clear" || "valueJson" in body;
  const complete = namespace && key && SETTING_SCOPES.includes(scope) && hasValue;
  return complete ? { namespace, key, scope } : null;
}
