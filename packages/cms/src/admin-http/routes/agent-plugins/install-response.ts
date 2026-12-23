import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { clientFacingRefusalBody } from "../../../core/client-facing-refusal.js";
import { agentPluginRowFields, type AgentPluginRowFields, type AgentPluginRowCandidate } from "../../http/agent-plugins.js";
import { publishFailure } from "./install-incident.js";
import type { AgentPluginInstallRefusal } from "./install.js";
import type { AgentPluginSetEnabledErrorPredicates } from "./shared.js";

/**
 * @file Response builders for the install upload (`./install`'s raw spec, mounted by the host):
 * which status and body each install refusal answers, and the row a successful install reports.
 * Error bodies carry a code and a plain message; no host path ever reaches them.
 *
 * The error classes are injected, not imported: the lifecycle classes live in the agent-plugins
 * package (which depends on this one) and the upload/install classes live in the host. The same
 * predicate shape `set-enabled` already takes (`AgentPluginSetEnabledErrorPredicates`) is reused.
 */

/** One refusal: the HTTP status and the `{ code, error }` body sent with it. */
export interface InstallRefusal extends AgentPluginInstallRefusal {
  /** Operator-side log line; only for refusals whose real cause must not reach the client. */
  readonly warning?: string;
}

/** The host's classification of one of its own upload/install error classes. */
export interface InstallHostErrorClass {
  readonly kind: "upload" | "install";
  readonly code: string;
  readonly message: string;
}

/** The lifecycle-owner predicates the install refusal ladder asks (bound from the real classes). */
export type InstallLifecycleErrorPredicates = Pick<AgentPluginSetEnabledErrorPredicates, "update" | "hostIncompatible" | "activationsUnreadable" | "activationsBusy">;

const TOO_LARGE_MESSAGE = "The .zip is larger than the 32 MiB limit.";
const UNPACKED_TOO_LARGE_MESSAGE = "The .zip is too big once unpacked: at most 4096 files, 16 MiB per file, 64 MiB in all.";

/** Plain-language text for each refusal the operator can fix by choosing a different file. */
const INSTALL_ERROR_MESSAGES: Readonly<Partial<Record<string, string>>> = {
  ARCHIVE_TOO_LARGE: TOO_LARGE_MESSAGE,
  DIGEST_MISMATCH: "The upload arrived damaged. Try again.",
  MANIFEST_MISSING: "No plugin.json found. Put plugin.json at the top of the .zip, or inside one folder.",
  MANIFEST_INVALID: "plugin.json is not a valid Agent Plugin manifest.",
  TOO_MANY_ENTRIES: UNPACKED_TOO_LARGE_MESSAGE,
  FILE_TOO_LARGE: UNPACKED_TOO_LARGE_MESSAGE,
  DECOMPRESSION_BOMB: UNPACKED_TOO_LARGE_MESSAGE,
  TOTAL_SIZE_EXCEEDED: UNPACKED_TOO_LARGE_MESSAGE,
};
const INSTALL_ERROR_FALLBACK_MESSAGE = "This .zip contains files or links that plugins may not include.";

/** Upload refusals with their own text; any other upload code answers with the refusal's own caller-safe message. */
const UPLOAD_ERROR_MESSAGES: Readonly<Partial<Record<string, string>>> = {
  PLUGIN_ID_TAKEN: "This plugin ID is already installed. Choose Replace existing version to upgrade it.",
  ARCHIVE_UNREADABLE: "This file is not a readable .zip.",
};

const ARCHIVE_TOO_LARGE_REFUSAL: InstallRefusal = { status: 413, body: { code: "AGENT_PLUGIN_ARCHIVE_TOO_LARGE", error: TOO_LARGE_MESSAGE } };
const ARCHIVE_UNREADABLE_REFUSAL: InstallRefusal = { status: 400, body: { code: "AGENT_PLUGIN_ARCHIVE_UNREADABLE", error: "The upload could not be read." } };

/**
 * Maps the raw body parser's error to its refusal: over the size cap is 413, anything else (a
 * compressed or truncated body) is unreadable. A nullish parser error is unreadable, never a throw.
 * @complexity O(1).
 */
export function bodyParseRefusal({ parseError }: { parseError: unknown }, _optional = {}): InstallRefusal {
  return (parseError as { type?: string } | null | undefined)?.type === "entity.too.large" ? ARCHIVE_TOO_LARGE_REFUSAL : ARCHIVE_UNREADABLE_REFUSAL;
}

/** @complexity O(1). */
function uploadErrorRefusal({ code, message }: InstallHostErrorClass): InstallRefusal {
  return {
    status: code === "ARCHIVE_UNREADABLE" ? 400 : 409,
    body: { code: `AGENT_PLUGIN_${code}`, error: UPLOAD_ERROR_MESSAGES[code] ?? message },
  };
}

/** @complexity O(1). */
function hostErrorRefusal(
  { host, error }: { host: InstallHostErrorClass; error: unknown },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined },
): InstallRefusal {
  if (host.kind === "upload") return uploadErrorRefusal(host);
  const { code } = host;
  if (code === "PUBLISH_FAILED") return publishFailure({ error }, { reporter });
  // Not the file's fault: an installed package could not be read. The message names it, no path.
  if (code === "IDENTITY_UNVERIFIABLE") return { status: 409, body: { code: `AGENT_PLUGIN_${code}`, error: host.message } };
  // Apart from the archive size limit, every other install refusal is the file's fault (400).
  return {
    status: code === "ARCHIVE_TOO_LARGE" ? 413 : 400,
    body: { code: `AGENT_PLUGIN_${code}`, error: INSTALL_ERROR_MESSAGES[code] ?? INSTALL_ERROR_FALLBACK_MESSAGE },
  };
}

/**
 * The refusal for a recognised install error, or `undefined` for anything else (the caller's redacted
 * 500; the install spec's mount answers that with this same operation).
 * Every update refusal (changed since the operator looked, bundled, downgrade, a pending recovery,
 * another plugin's package) and an incompatible host are conflicts with the installed state: 409
 * with the lifecycle owner's code and its own plain message, which never carries a host path.
 * The activation-record faults and publish failures may name host paths, so they alone answer with fixed copy and an
 * incident reference; the other lifecycle, upload and install refusals are caller-safe and record nothing.
 * @complexity O(1).
 */
export function knownInstallRefusal(
  { error, classifyHostError, lifecycleErrors }: {
    error: unknown;
    classifyHostError: (required: { error: unknown }) => InstallHostErrorClass | undefined;
    lifecycleErrors: InstallLifecycleErrorPredicates;
  },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): InstallRefusal | undefined {
  if (lifecycleErrors.update(error) || lifecycleErrors.hostIncompatible(error)) {
    const refusal = new ClientFacingError({ apiError: { code: error.code, message: error.message } });
    return { status: 409, body: { code: refusal.apiError.code, ...clientFacingRefusalBody({ refusal }, { includeCode: false }) } };
  }
  const hostError = classifyHostError({ error });
  if (hostError) return hostErrorRefusal({ host: hostError, error }, { reporter });
  const unreadable = lifecycleErrors.activationsUnreadable(error);
  if (unreadable || lifecycleErrors.activationsBusy(error)) {
    const code = unreadable ? "AGENT_PLUGIN_ACTIVATIONS_UNREADABLE" : "AGENT_PLUGIN_ACTIVATIONS_BUSY";
    const message = recordFailureCopy({ error, message: "Could not install the plugin. Try again.", operation: "agent-plugin.install", step: "Install uploaded plugin" }, { reporter });
    return { status: 409, body: { code, error: message }, warning: message };
  }
  return undefined;
}

/** The installed plugin's row, as the list route reports it. */
type InstalledAgentPluginRow<C extends AgentPluginRowCandidate> = AgentPluginRowFields<C> & {
  readonly enabled: boolean;
};

/**
 * Builds the response row for a just-installed plugin, or null when the read model does not list it;
 * omitted display metadata becomes explicit nulls. Named fields only: the candidate is never spread,
 * so no host path or internal field reaches the wire.
 * @complexity O(1).
 */
export function installedAgentPluginRow<C extends AgentPluginRowCandidate>({ candidate }: { candidate: C | undefined }, _optional = {}): InstalledAgentPluginRow<C> | null {
  if (!candidate) return null;
  return {
    enabled: candidate.enabled,
    ...agentPluginRowFields({ candidate }),
  };
}
