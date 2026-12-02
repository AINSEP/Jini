import { createSourceControlCredential, updateSourceControlCredential, type SourceControlCredentialWriteDeps } from "./store.js";
import { proposeSourceControlCredential, type SourceControlCredentialSetupDeps } from "./credential-setup.js";

/** Host-owned credential policy and secure-card transport, shared by HTTP writes and tools. */
export type SourceControlCredentialHost = Pick<SourceControlCredentialSetupDeps,
  "deps" | "defineSecretCardTool" | "applyPluginCredentialCard" | "findPluginCredentialCard" |
  "askThenReport" | "credentialSaveToolId" | "credentialFormUriHost" | "backupRepositoryRules" |
  "credentialText" | "formatCredentialHint" | "reportCredentialFailure" | "assertCredentialFreeField" |
  "buildSourceControlProvider" | "isProjectKeyCreateConflictError">;

export type BoundSourceControlCredentialWriteDeps = Omit<SourceControlCredentialWriteDeps, keyof SourceControlCredentialHost>;
export type BoundSourceControlCredentialSetupDeps = Omit<SourceControlCredentialSetupDeps, keyof SourceControlCredentialHost>;
export type SourceControlCredentialWriteHost = Pick<SourceControlCredentialWriteDeps,
  "deps" | "assertCredentialFreeField" | "buildSourceControlProvider" | "isProjectKeyCreateConflictError">;

/** Bind only policy; repositories, keys, clocks and caller context stay request-scoped.
 * @complexity O(1) per call before the underlying credential operation.
 */
export function bindSourceControlCredentialStore({ host }: { host: SourceControlCredentialWriteHost }, _optional: Record<string, never> = {}) {
  return {
    createSourceControlCredential: ({ deps, input }: {
      deps: BoundSourceControlCredentialWriteDeps; input: Parameters<typeof createSourceControlCredential>[0]["input"];
    }, optional: Parameters<typeof createSourceControlCredential>[1] = {}): ReturnType<typeof createSourceControlCredential> => createSourceControlCredential({ deps: { ...deps, ...host }, input }, optional),
    updateSourceControlCredential: ({ deps, input }: {
      deps: BoundSourceControlCredentialWriteDeps; input: Parameters<typeof updateSourceControlCredential>[0]["input"];
    }, optional: Parameters<typeof updateSourceControlCredential>[1] = {}): ReturnType<typeof updateSourceControlCredential> => updateSourceControlCredential({ deps: { ...deps, ...host }, input }, optional),
  };
}

/** Add the secure-card transport without requiring HTTP credential writers to bind a UI.
 * @complexity O(1) before the underlying credential operation.
 */
export function bindSourceControlCredentials({ host }: { host: SourceControlCredentialHost }, _optional: Record<string, never> = {}) {
  return {
    ...bindSourceControlCredentialStore({ host }),
    proposeSourceControlCredential: (required: Omit<Parameters<typeof proposeSourceControlCredential>[0], "deps"> & {
      deps: BoundSourceControlCredentialSetupDeps;
    }, optional: Parameters<typeof proposeSourceControlCredential>[1] = {}): ReturnType<typeof proposeSourceControlCredential> => proposeSourceControlCredential({ ...required, deps: { ...required.deps, ...host } }, optional),
  };
}
