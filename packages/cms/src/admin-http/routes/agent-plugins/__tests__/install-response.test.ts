import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import { expect, it, vi } from "vitest";
import { bodyParseRefusal, installedAgentPluginRow, knownInstallRefusal, type InstallLifecycleErrorPredicates } from "../install-response.js";

class UpdateError extends Error { readonly code = "AGENT_PLUGIN_UPDATE_DIGEST_MISMATCH"; }
class BusyError extends Error {}
class UnreadableError extends Error {}
class HostUploadError extends Error { constructor(readonly code: string, message: string) { super(message); } }
class HostInstallError extends Error { constructor(readonly code: string) { super("/srv/host/path/plugin.json"); } }

const lifecycleErrors: InstallLifecycleErrorPredicates = {
  update: (error): error is UpdateError => error instanceof UpdateError,
  hostIncompatible: (_error): _error is UpdateError => false,
  activationsUnreadable: (error): error is UnreadableError => error instanceof UnreadableError,
  activationsBusy: (error): error is BusyError => error instanceof BusyError,
};
const classifyHostError = ({ error }: { error: unknown }) => error instanceof HostUploadError ? { kind: "upload" as const, code: error.code, message: error.message }
  : error instanceof HostInstallError ? { kind: "install" as const, code: error.code, message: error.message } : undefined;
const refuseWith = (error: unknown, reporter?: ReturnType<typeof createRecordingReporter>["reporter"]) => knownInstallRefusal({ error, classifyHostError, lifecycleErrors }, { reporter });

const recording = () => createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001", "ERR-1111-1111-1111-0002"], iso: "2026-01-01T00:00:00.000Z" });

it("keeps parser, archive and lifecycle refusal bodies stable without exposing warnings", () => {
  const { reporter, reports } = recording();
  const record = vi.spyOn(reporter, "record");
  const refuse = (error: unknown) => refuseWith(error, reporter);
  expect(bodyParseRefusal({ parseError: { type: "entity.too.large" } })).toEqual({ status: 413, body: { code: "AGENT_PLUGIN_ARCHIVE_TOO_LARGE", error: "The .zip is larger than the 32 MiB limit." } });
  expect(bodyParseRefusal({ parseError: null })).toEqual({ status: 400, body: { code: "AGENT_PLUGIN_ARCHIVE_UNREADABLE", error: "The upload could not be read." } });
  expect(refuse(new UpdateError("changed since you looked"))).toEqual({ status: 409, body: { code: "AGENT_PLUGIN_UPDATE_DIGEST_MISMATCH", error: "changed since you looked" } });
  expect(refuse(new HostUploadError("PLUGIN_ID_TAKEN", "raw"))).toEqual({ status: 409, body: { code: "AGENT_PLUGIN_PLUGIN_ID_TAKEN", error: "This plugin ID is already installed. Choose Replace existing version to upgrade it." } });
  expect(refuse(new HostUploadError("ARCHIVE_UNREADABLE", "raw"))?.status).toBe(400);
  expect(refuse(new HostUploadError("OTHER", "own message"))?.body.error).toBe("own message");
  expect(refuse(new HostInstallError("ARCHIVE_TOO_LARGE"))?.status).toBe(413);
  const unknownInstall = refuse(new HostInstallError("SYMLINK"));
  expect(unknownInstall).toEqual({ status: 400, body: { code: "AGENT_PLUGIN_SYMLINK", error: "This .zip contains files or links that plugins may not include." } });
  // Lifecycle, upload and install refusals are caller-safe typed answers: no incident reference, nothing recorded.
  expect(JSON.stringify([refuse(new UpdateError("changed since you looked")), refuse(new HostUploadError("OTHER", "own message")), unknownInstall])).not.toContain("ERR-");
  expect(reports).toHaveLength(0);
  expect(record).not.toHaveBeenCalled();
  const busy = refuse(new BusyError("lock at /srv/host/activations.lock"));
  expect(busy?.status).toBe(409);
  expect(record).toHaveBeenCalledTimes(1);
  expect(busy?.body).toEqual({ code: "AGENT_PLUGIN_ACTIVATIONS_BUSY", error: "Could not install the plugin. Try again. (error ERR-1111-1111-1111-0001)" });
  // The busy lock is an unexpected fault: it records exactly one incident, whose id the copy names.
  expect(reports).toHaveLength(1);
  expect(JSON.stringify(busy?.body)).not.toContain("/srv/host");
  expect(busy?.warning).toEqual(busy?.body.error);
  expect(busy?.warning).not.toContain("/srv/host/activations.lock");
  expect(refuse(new Error("private driver detail"))).toBeUndefined();
});

it("builds the installed row from named fields only", () => {
  const candidate = { pluginId: "p", keywords: ["k"], enabled: true, skills: [], mcpServerIds: ["m"], displayName: "P", hostPath: "/srv/secret", id: "p@1", provides: ["cap:a"], maturity: "stable" as const, origin: "uploaded" as const };
  const row = installedAgentPluginRow({ candidate });
  expect(row).toEqual({ pluginId: "p", displayName: "P", summary: null, version: null, description: null, keywords: ["k"], enabled: true,
    mcpServerIds: ["m"], skills: [], maturity: "stable", origin: "uploaded", hostOk: undefined, missingRequires: [], requiredBy: [], archiveDigest: undefined });
  const origin: "uploaded" | undefined = row?.origin;
  const maturity: "stable" | undefined = row?.maturity;
  expect([origin, maturity]).toEqual(["uploaded", "stable"]);
  expect(JSON.stringify(row)).not.toContain("/srv/secret");
  expect(installedAgentPluginRow({ candidate: undefined })).toBeNull();
});

it("answers an explicit null displayName when the candidate omits one", () => {
  const candidate = { pluginId: "bare", keywords: [], skills: [], mcpServerIds: [], enabled: true };
  expect(installedAgentPluginRow({ candidate })).toMatchObject({ pluginId: "bare", displayName: null, summary: null, version: null, description: null });
});

it("preserves provided installed-plugin summary, version and description verbatim", () => {
  const candidate = { pluginId: "calendar", keywords: [], skills: [], mcpServerIds: [], enabled: false,
    displayName: "Calendar", summary: "Sync team events", description: "Read the team calendar", version: "2.1.0" };
  expect(installedAgentPluginRow({ candidate })).toMatchObject({
    pluginId: "calendar", displayName: "Calendar", summary: "Sync team events", description: "Read the team calendar", version: "2.1.0",
  });
});

it("reports the original publish failure once without blaming the archive", () => {
  const { reporter, reports } = recording();
  const error = new HostInstallError("PUBLISH_FAILED");
  const refusal = refuseWith(error, reporter);
  expect(refusal).toStrictEqual({ status: 500, body: {
    code: "AGENT_PLUGIN_PUBLISH_FAILED", error: "Could not install the plugin. Try again. (error ERR-1111-1111-1111-0001)",
  } });
  expect(reports).toHaveLength(1);
  expect(reports[0]?.error).toBe(error);
  expect(reports[0]?.context.incidentId).toBe("ERR-1111-1111-1111-0001");
  expect(JSON.stringify(refusal)).not.toContain("/srv/host");
});

it("distinguishes an unreadable activation record from a busy lock", () => {
  const { reporter, reports } = recording();
  const error = new UnreadableError("/srv/host/activations.json");
  const message = "Could not install the plugin. Try again. (error ERR-1111-1111-1111-0001)";
  expect(refuseWith(error, reporter)).toStrictEqual({
    status: 409, body: { code: "AGENT_PLUGIN_ACTIVATIONS_UNREADABLE", error: message }, warning: message,
  });
  expect(reports).toHaveLength(1);
  expect(reports[0]?.error).toBe(error);
});

const plainFailure = { status: 500, body: { code: "AGENT_PLUGIN_PUBLISH_FAILED", error: "Could not install the plugin. Try again." } };

it("uses fixed install copy without a reporter", () => {
  expect(refuseWith(new HostInstallError("PUBLISH_FAILED"))).toStrictEqual(plainFailure);
});

it.each([UNAVAILABLE_ERROR_ID, "/srv/host/bad-reference", "throw"])("omits an unusable publish reference (%s)", reference => {
  const { reporter } = recording();
  const record = vi.spyOn(reporter, "record").mockImplementation(() => {
    if (reference === "throw") throw new Error("/srv/host/no-logger");
    return { errorId: reference };
  });
  const answer = refuseWith(new HostInstallError("PUBLISH_FAILED"), reporter);
  expect(record).toHaveBeenCalledTimes(1);
  expect(answer).toStrictEqual(plainFailure);
  expect(answer?.body.error).not.toContain(UNAVAILABLE_ERROR_ID);
  expect(answer?.body.error).not.toContain("/srv/host");
});

it("answers an unverifiable plugin identity as a conflict with its own message, not as a bad file", () => {
  expect(refuseWith(new HostInstallError("IDENTITY_UNVERIFIABLE"))).toStrictEqual({
    status: 409,
    body: { code: "AGENT_PLUGIN_IDENTITY_UNVERIFIABLE", error: new HostInstallError("IDENTITY_UNVERIFIABLE").message },
  });
});
