import type { HttpRequest, HttpResponse, RequestRedirect } from "@jini-ai/core/primitives";
import type { BackupRepositoryState, CommitFile, SourceControlCommitResult, SourceControlHostFacts, RepositoryTargetValidator, DescribedTransportError as TransportError } from "../contracts.js";
export type { CommitFile, SourceControlCommitResult, SourceControlHostFacts, RepositoryTarget, RepositoryTargetValidator } from "../contracts.js";

/**
 * @file The contract a git-host provider MODULE (shipped inside an Agent Plugin) is written against.
 *
 * Git-host vendors live in plugins, not core (the bundled `github` plugin ships
 * `@jini-ai/agent-plugins/github/source-control/github.mjs` today). Core loads a plugin's module
 * through the host's provider registry, builds it with a
 * {@link SourceControlProviderKit}, and calls the generic operations below: committing the site's
 * static export (`source_control_execute_commit`), reading a token's account name (the admin Source
 * Control page), writing files through a saved custom credential (`custom_credential_write_files`)
 * and pushing a site backup (`site_backup_*`). Saved API-key labels in `saved-key-bindings.ts` are the host's credential
 * bindings; vendor operations remain in the plugin.
 *
 * Every operation reports failure as a value, never a throw. `network-unreachable` always means no
 * response arrived (so says nothing about the credential); `provider-error` means the host answered
 * and refused; `diverged` means the branch moved and nothing was overwritten.
 */

export interface CommitSiteInput {
  readonly folder?: string;
  readonly previousManagedManifestPath?: string;
  readonly token: string;
  readonly owner: string;
  readonly repo: string;
  /** The repository's default branch when omitted. */
  readonly branch?: string;
  readonly commitMessage: string;
  readonly files: readonly CommitFile[];
}

/** A failure of a credentialed call. `logDetail` is for the server log only, never the model. */
export type ProviderCallFailure =
  | { ok: false; code: "provider-error"; message: string }
  | { ok: false; code: "network-unreachable"; message: string; logDetail: string };

/** Where a custom-credential call goes: the credential's own API base URL plus the ready-made
 *  `Authorization` header core built from the saved connection. */
export interface CredentialedRepositoryTarget {
  readonly baseUrl: string;
  readonly authorization: string;
  readonly owner: string;
  readonly repo: string;
}

export interface WriteFile {
  readonly path: string;
  readonly content: string;
}

export interface FileWriteState {
  readonly path: string;
  readonly exists: boolean;
}

/** The read-only reconnaissance a confirmed write builds on, so the commit lands on exactly the tree
 *  the human was shown. */
export interface FileWritePlan {
  readonly parentCommitSha: string;
  readonly baseTreeSha: string;
  readonly fileStates: readonly FileWriteState[];
}

export type FileWritePlanResult = { ok: true; plan: FileWritePlan } | { ok: false; code: "branch-not-found"; message: string } | ProviderCallFailure;

export type CommitFilesResult = { ok: true; commitSha: string; commitUrl: string } | { ok: false; code: "diverged"; message: string } | ProviderCallFailure;

export type InspectBackupRepositoryFailureCode = "repo-not-found" | "repo-not-private" | "no-push-permission" | "repo-empty" | "branch-not-found" | "folder-is-file";

export type InspectBackupRepositoryResult =
  | { ok: true; state: BackupRepositoryState }
  | { ok: false; code: InspectBackupRepositoryFailureCode; message: string }
  | ProviderCallFailure;

export interface UploadedBackupBlob {
  readonly path: string;
  readonly blobSha: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** A small UTF-8 file sent inside the tree request instead of as its own blob, for a provider that
 *  accepts that ({@link SourceControlProviderOperations.backupInlineTextMaxBytes}). */
export interface InlineBackupText {
  readonly path: string;
  readonly text: string;
  readonly bytes: number;
  readonly sha256: string;
}

export type BackupTreeEntry = UploadedBackupBlob | InlineBackupText;

export interface CommitBackupTreeInput extends CredentialedRepositoryTarget {
  readonly branch: string;
  readonly folder: string;
  readonly commitMessage: string;
  readonly parentCommitSha: string;
  readonly baseTreeSha: string;
  readonly htmlUrl: string;
  readonly entries: readonly BackupTreeEntry[];
}

/** What a provider module's `create()` returns: the operations only. */
export interface SourceControlProviderOperations {
  commitSite(input: CommitSiteInput): Promise<SourceControlCommitResult>;
  /** The account name a token belongs to, or `null` when it cannot be learned. Never throws. */
  readAccountLabel(token: string): Promise<string | null>;
  planFileWrite(input: CredentialedRepositoryTarget & { readonly branch: string; readonly files: readonly WriteFile[] }): Promise<FileWritePlanResult>;
  commitFiles(
    input: CredentialedRepositoryTarget & { readonly branch: string; readonly commitMessage: string; readonly files: readonly WriteFile[] },
    plan: FileWritePlan,
  ): Promise<CommitFilesResult>;
  /** The largest UTF-8 file {@link commitBackupTree} accepts inline as an {@link InlineBackupText}
   *  instead of an uploaded blob. Absent: every file is uploaded with {@link uploadBackupBlob}. */
  readonly backupInlineTextMaxBytes?: number;
  inspectBackupRepository(input: CredentialedRepositoryTarget & { readonly branch?: string; readonly folder: string }): Promise<InspectBackupRepositoryResult>;
  uploadBackupBlob(target: CredentialedRepositoryTarget, file: { readonly path: string; readonly content: Uint8Array }): Promise<{ ok: true; blob: UploadedBackupBlob } | ProviderCallFailure>;
  commitBackupTree(input: CommitBackupTreeInput): Promise<CommitFilesResult>;
}

/** A built provider: the module's operations plus the host facts its plugin declares, and the
 *  module's own owner/repo rules when it has them. */
export type SourceControlProvider = SourceControlProviderOperations & SourceControlHostFacts & { readonly supportsFolder?: boolean; readonly validateTarget?: RepositoryTargetValidator };

/** A transport error, described without leaking it: `refusal` is set (caller-safe text) only when the
 *  egress policy refused the request; `logDetail` is for the server log. */
export type DescribedTransportError = Readonly<TransportError>;

/**
 * What a module may call that is not a Node builtin: a plugin ships no npm dependencies.
 * why: this is the plugin module ABI. Shipped provider modules (`@jini-ai/agent-plugins/github`)
 * call `kit.fetch(url, init)` positionally, like the deploy and form-destination kits, so the
 * args rule does not apply here; an object signature would hand them `url === undefined`.
 */
export interface SourceControlProviderKit {
  readonly repositoryPaths: import("../contracts.js").SourceControlProviderKit["repositoryPaths"];
  /** Plain `fetch`, looked up at call time. */
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** A `RequestInit` that never follows a redirect. */
  redirectGuardInit(init: RequestInit): RequestInit;
  /** Throws when `response` is a redirect, so a token is never sent on to another host. */
  assertNotRedirected(response: Response, hostName: string): void;
  /** True for the error {@link assertNotRedirected} throws. */
  isRedirectRefusal(error: unknown): boolean;
  /** The guarded outbound-HTTP seam (ADR-038) for credentialed custom-credential calls. */
  readonly httpClient: SourceControlKitHttpClient;
  describeTransportError(error: unknown): DescribedTransportError;
  /** Waits before a retry. Optional so a hand-built kit may omit it; a module falls back to a timer. */
  sleep?(ms: number): Promise<void>;
}

/**
 * The guarded client as a provider module sees it.
 * why: positional on purpose, like the rest of the kit: shipped modules call
 * `kit.httpClient.send(request, { redirect: "error" })`, so the core object-shaped
 * `HttpClientPort` (`send({ request }, options)`) would hand them `request === undefined`.
 */
export interface SourceControlKitHttpClient {
  send(request: HttpRequest, options?: { redirect?: RequestRedirect }): Promise<HttpResponse>;
}

/** A provider module's default export. */
export interface SourceControlProviderModule {
  readonly supportsFolder?: boolean;
  create(context: { readonly kit: SourceControlProviderKit }): SourceControlProviderOperations;
  /** Optional, needs no kit, so core can refuse a malformed target before building anything or
   *  raising a dialog. Core still applies its own generic one-path-segment rule afterwards. */
  validateTarget?: RepositoryTargetValidator;
}
