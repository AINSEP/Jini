import type { SettingsErrorMapping } from "@jini-ai/core/contracts/site/http-kit-settings";
import { observeTrackerReturn } from "@jini-ai/core/errors/idioms";
import { recordFailureReference } from "@jini-ai/core/errors/reporter";
import type { Response } from "express";
import { reportRouteInternalError } from "../internal-error.js";
import type { SettingsHttpOptions } from "./contracts.js";
export type { SettingsErrorMapping };

export const SETTINGS_REQUEST_FAILED = "The server could not finish this settings request. Try again.";
const MAPPING_FALLBACK = "The settings request was refused. Check the requested setting and try again.";

type MappedFailure = {
  response: Pick<Response, "status" | "json">; error: unknown; mappings: readonly SettingsErrorMapping[];
};

/** Write a declared settings refusal using fixed copy. */
export function respondToMappedSettingsError(
  { response, error, mappings }: MappedFailure,
  _optional: Record<string, never> = {},
): boolean {
  const mapping = mappings.find(candidate => candidate.matches(error));
  if (!mapping) return false;
  response.status(mapping.status).json({ error: mapping.message ?? MAPPING_FALLBACK, code: mapping.code });
  return true;
}

/** Write the first matching status and code, or fixed copy for an unknown failure. */
export function respondToSettingsError(required: MappedFailure, _optional: Record<string, never> = {}): void {
  if (respondToMappedSettingsError(required)) return;
  required.response.status(500).json({ error: SETTINGS_REQUEST_FAILED, code: "INTERNAL_ERROR" });
}

/** Resolve one reference through the structured reporter or the legacy settings diagnostic sink. */
export function recordSettingsFailure(
  { error, operation, step }: { error: unknown; operation: string; step: string },
  { reporter, onError }: SettingsHttpOptions = {},
): string | undefined {
  if (reporter) return recordFailureReference({ error, operation, step }, { reporter });
  return reportRouteInternalError({ report: { error }, logSource: step, message: SETTINGS_REQUEST_FAILED }, {
    incidentReference: true,
    onInternalError: onError ? ({ correlationId }) => observeTrackerReturn({ value: onError({ operation, error, requestId: correlationId }) }) : undefined,
  }).requestId;
}
