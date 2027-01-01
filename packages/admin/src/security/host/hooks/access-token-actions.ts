import type { AdminPublishCredentialSummary } from "../../api/security-api.types.js";
import type { AdminSourceControlCredentialSummary } from "../../../source-control/api/source-control-api.types.js";
import { CREDENTIAL_STATUS_UNCONFIRMED, accessTokenMakeDefaultErrorMessage, accessTokenRemoveErrorMessage } from "../../security-copy.js";
import { withDefaultHostsTaken, type AccessTokenKind, type AccessTokenRow } from "../../access-token-rows.js";
import type { AccessTokensArgs, DraftFields } from "./use-access-tokens.hooks.js";
import { existingTokenDraft, IDLE } from "./access-token-state.hooks.js";
import { writeCredential, mergeRaw, accessTokenActionErrorMessage } from "./access-token-store-operations.js";
import type { useAccessTokenQueries } from "./access-token-queries.hooks.js";
import type { useAccessTokenStores } from "./access-token-stores.hooks.js";
import type { useAccessTokenDrafts } from "./access-token-drafts.hooks.js";
import type { useAccessTokenRefresh } from "./access-token-refresh.hooks.js";

export interface AccessTokenActionContext {
  args: AccessTokensArgs;
  queries: ReturnType<typeof useAccessTokenQueries>;
  stores: ReturnType<typeof useAccessTokenStores>;
  drafts: ReturnType<typeof useAccessTokenDrafts>;
  refresh: ReturnType<typeof useAccessTokenRefresh>;
  rows: AccessTokenRow[] | undefined;
}


  /** Applies explicit site opt-in through the shared attachment owner, then refreshes metadata.
   * Per-key pending guards prevent duplicate clicks; failures leave usage unchanged and visible.
   * @complexity O(n log n) refresh time and O(n) space for n saved keys; no per-key HTTP requests.
   */
export async function setCustomKeyUse({ context, row, use }: { context: AccessTokenActionContext; row: AccessTokenRow; use: boolean }, _optional = {}): Promise<void> {
  const deps = context.args.deps;
  const { port, t } = context.args;
  const { describeApiError } = deps;
  const { setCustomKeyBusy, customKeyPending } = context.drafts;
  const { reloadAllStores } = context.refresh;
    if (row.scope !== "project" || customKeyPending.current.has(row.id)) return;
    customKeyPending.current.add(row.id);
    setCustomKeyBusy(prev => ({ ...prev, [row.id]: { saving: true, error: null } }));
    try {
      await port.custom.useKey({ keyId: row.id, use });
      await reloadAllStores();
      setCustomKeyBusy(prev => ({ ...prev, [row.id]: IDLE }));
    } catch (err) {
      setCustomKeyBusy(prev => ({ ...prev, [row.id]: { saving: false, error: describeApiError({ e: err, fallback: t(CREDENTIAL_STATUS_UNCONFIRMED) }) } }));
    } finally {
      customKeyPending.current.delete(row.id);
    }
  }

export function mergeCredential({ context, kind, result, isNew }: { context: AccessTokenActionContext; kind: AccessTokenKind; result: AdminPublishCredentialSummary | AdminSourceControlCredentialSummary; isNew: boolean }, _optional: Record<string, never> = {}): void {
  const { setPublishCredentials, setSourceControlCredentials } = context.stores;
    if (kind === "publish") {
      const row = result as AdminPublishCredentialSummary;
      setPublishCredentials((prev) => ({ ...prev, status: "ok", rows: mergeRaw({ list: prev.rows ?? [], result: row, isNew }) }));
    } else {
      const row = result as AdminSourceControlCredentialSummary;
      setSourceControlCredentials((prev) => ({ ...prev, status: "ok", rows: mergeRaw({ list: prev.rows ?? [], result: row, isNew }) }));
    }
  }

async function refetchStore({ context, kind }: { context: AccessTokenActionContext; kind: AccessTokenKind }, _optional: Record<string, never> = {}): Promise<void> {
  const { port } = context.args;
  const { setPublishCredentials, setSourceControlCredentials } = context.stores;
    if (kind === "publish") setPublishCredentials({ status: "ok", rows: (await port.publish.list()).credentials });
    else setSourceControlCredentials({ status: "ok", rows: (await port.sourceControl.list()).credentials });
  }

  /** Seeds a row's FIRST draft update from the persisted row (name AND username included), not a
   *  blank draft — fixes a HIGH audit finding (2026-08-19 Codex sol bug/architecture audit): the
   *  previous `prev[rowId] ?? blankDraft()` fallback seeded `name: ""` whenever Token/Account/Username
   *  was the first field touched, so the very next render displayed a cleared Name field and disabled
   *  Save until the user retyped it — see {@link existingRowState}'s own analogous, already-correct
   *  fallback (`row.name`), which this now matches. Username joined this same fallback on 2026-09-01:
   *  once a custom row can carry a saved {@link AccessTokenRow.username}, touching Token first (before
   *  ever touching Username) would otherwise blank a saved username out of the draft the identical way
   *  it used to blank Name. @complexity O(n) for n saved rows. */
export function setExistingField({ context, rowId, patch }: { context: AccessTokenActionContext; rowId: string; patch: Partial<DraftFields> }, _optional: Record<string, never> = {}): void {
  const deps = context.args.deps;
  const { locale } = context.args;
  const { credentialDraftError } = deps;
  const { setExistingDrafts, setExistingBusy } = context.drafts;
  const { rows } = context;
  const persistedRow = rows?.find((r) => r.id === rowId);
  // Before the stores arrive there is no metadata to seed; a blank draft would hide the saved name.
  if (!persistedRow) return;
    const token = patch.token;
    if (token !== undefined) setExistingBusy(prev => ({ ...prev, [rowId]: { saving: prev[rowId]?.saving ?? false, error: credentialDraftError({ value: token }, { locale }) } }));
    setExistingDrafts((prev) => {
      return { ...prev, [rowId]: { ...existingTokenDraft({ row: persistedRow, draft: prev[rowId] }), ...patch } };
    });
  }

  /** Removes a saved row, now with real error handling (Terra audit MEDIUM finding, 2026-08-19):
   *  this used to await the API call with no `try`/`catch`, per-row busy/error state, or caught
   *  rejection at all — a normal failure (auth, network, server error) produced an unhandled
   *  rejection and left the operator staring at a row that looked untouched, with no way to tell
   *  the remove had not applied. A rejection now lands in {@link existingBusy}, the SAME per-row
   *  state {@link replaceToken} already renders through `state.error` — no new UI surface needed.
   *  @complexity O(1) plus one network round trip. */
export async function removeToken({ context, row }: { context: AccessTokenActionContext; row: AccessTokenRow }, _optional: Record<string, never> = {}): Promise<void> {
  const deps = context.args.deps;
  const { port, t, locale } = context.args;
  const { setExistingBusy } = context.drafts;
    setExistingBusy((prev) => ({ ...prev, [row.id]: { saving: true, error: null } }));
    try {
      if (row.kind === "custom") await port.custom.remove({ id: row.id });
      else if (row.kind === "publish") await port.publish.remove({ id: row.id });
      else await port.sourceControl.remove({ id: row.id });
    } catch (err) {
      setExistingBusy((prev) => ({ ...prev, [row.id]: { saving: false, error: accessTokenActionErrorMessage({ deps, err, t, locale, template: accessTokenRemoveErrorMessage }) } }));
      return;
    }
    dropRemovedRow({ context, row });
    setExistingBusy((prev) => ({ ...prev, [row.id]: IDLE }));
    // The token is already gone: a failing re-read is a load problem, so the full reload reports it as one.
    try { await rereadAfterRemove({ context, kind: row.kind }); } catch { await context.refresh.reloadAllStores(); }
  }

/** Takes a server-confirmed removal out of the local inventory without waiting for a re-read. */
function dropRemovedRow({ context, row }: { context: AccessTokenActionContext; row: AccessTokenRow }, _optional: Record<string, never> = {}): void {
  const { setPublishCredentials, setSourceControlCredentials, setCustomCredentials } = context.stores;
  const without = <T extends { rows?: readonly { id: string }[] }>(prev: T): T =>
    ({ ...prev, ...(prev.rows ? { rows: prev.rows.filter((item) => item.id !== row.id) } : {}) });
  if (row.kind === "custom") setCustomCredentials(without);
  else if (row.kind === "publish") setPublishCredentials(without);
  else setSourceControlCredentials(without);
}

async function rereadAfterRemove({ context, kind }: { context: AccessTokenActionContext; kind: AccessTokenRow["kind"] }, _optional: Record<string, never> = {}): Promise<void> {
  if (kind !== "custom") return refetchStore({ context, kind });
  context.stores.setCustomCredentials({ status: "ok", rows: (await context.args.port.custom.list()).credentials });
}

  /** Splices the server-confirmed promotion into the right store's local state, via
   *  `deployment/rules.ts`'s `withPromotedDefault` — the `makeDefault` counterpart of
   *  {@link mergeCredential}. Reused rather than reimplemented (terra review 2026-09-20): the old
   *  `makeDefault` treated the write AND the reconcile refetch below as one unit inside a single
   *  try/catch, so a refetch that failed on its own (a real, separate network call) reported the
   *  WHOLE promotion as failed and left the pre-promotion list on screen, even though the server had
   *  already confirmed it. `custom` rows never reach `makeDefault` (`AccessTokensTab.tsx`'s
   *  `TokenRowDefaultIndicator` never renders a "Make default" control for a singleton custom group),
   *  so only the two branches `refetchStore` itself already handles are needed here.
   *  @complexity O(1) dispatch; O(n) inside `withPromotedDefault`. */
function applyPromotedDefault({ context, kind, result }: { context: AccessTokenActionContext; kind: AccessTokenKind; result: AdminPublishCredentialSummary | AdminSourceControlCredentialSummary }, _optional: Record<string, never> = {}): void {
  const deps = context.args.deps;
  const { withPromotedDefault } = deps;
  const { setPublishCredentials, setSourceControlCredentials } = context.stores;
    if (kind === "publish") setPublishCredentials((prev) => ({ ...prev, status: "ok", rows: withDefaultHostsTaken({ rows: withPromotedDefault({ credentials: prev.rows ?? [], promoted: result as AdminPublishCredentialSummary }), promoted: result as AdminPublishCredentialSummary }) }));
    else setSourceControlCredentials((prev) => ({ ...prev, status: "ok", rows: withPromotedDefault({ credentials: prev.rows ?? [], promoted: result as AdminSourceControlCredentialSummary }) }));
  }

  /** Same error-handling fix as {@link removeToken}'s own doc, for the "Make default" action. */
export async function makeDefault({ context, row }: { context: AccessTokenActionContext; row: AccessTokenRow }, _optional: Record<string, never> = {}): Promise<void> {
  const deps = context.args.deps;
  const { port, t, locale } = context.args;
  const { setExistingBusy } = context.drafts;
    if (row.isDefault) return;
    setExistingBusy((prev) => ({ ...prev, [row.id]: { saving: true, error: null } }));
    try {
      const result = await writeCredential({ port, kind: row.kind, mode: { type: "update", id: row.id }, patch: { isDefault: true } });
      applyPromotedDefault({ context, kind: row.kind, result });
      await refetchStore({ context, kind: row.kind }).catch(() => {
        // The confirmed promotion stays visible even if the reconciliation read fails.
      });
      setExistingBusy((prev) => ({ ...prev, [row.id]: IDLE }));
    } catch (err) {
      setExistingBusy((prev) => ({ ...prev, [row.id]: { saving: false, error: accessTokenActionErrorMessage({ deps, err, t, locale, template: accessTokenMakeDefaultErrorMessage }) } }));
    }
  }

