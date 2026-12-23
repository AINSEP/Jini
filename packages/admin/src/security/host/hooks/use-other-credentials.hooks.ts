import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { CredentialTokenHint } from "@jini-ai/core/contracts/site/secrets-credential-token";
import type { AdminExternalMcpServer } from "@jini-ai/core/contracts/site/cms-external-mcp";
import type { Translate } from "@jini-ai/core/text";
import { accessTokenCategoryMatches, type AccessTokenCategoryId } from "../../access-token-categories.js";
import type { OtherCredentialsPort } from "./other-credentials-port.hooks.js";
import * as operations from "./other-credential-store-operations.js";
import type { RawStoreItem, StoreState } from "./other-credential-store-operations.js";

/** Each store keeps its own inventory and failure; refreshes share the serialized write lane.
 * Search and category are controlled by the host's combined credential list. */

export interface OtherCredentialStoreInfo {
  readonly id: "site-assistant" | "admin-byok" | "media-provider" | "external-mcp";
  readonly label: string; readonly category: Exclude<AccessTokenCategoryId, "all">; readonly purposeLabel: string;
  readonly supportsReplace: boolean; readonly screenLabel: string; readonly screenPath: string;
}

export interface OtherCredentialRowState {
  /** `${storeId}:${itemId}` — stable across re-renders, and unique even though `media-provider`/
   *  `external-mcp` can each hold more than one item. */
  readonly key: string;
  readonly store: OtherCredentialStoreInfo;
  /** The specific item within a multi-item store (a provider id or server id) — equal
   *  to `store.id` itself for the three single-scope stores, which only ever have one possible item. */
  readonly itemId: string;
  /** This row's own display name — the store's generic label for a single-scope store, or the
   *  item's own name (a media provider's catalog label, an MCP server's own label) for a multi-item one. */
  readonly name: string;
  /** What `§10`'s "never a reveal control" ceiling actually allows showing — a masked tail or an
   *  environment-variable-name count. See `rules.ts`'s `maskedTailFact`/`envNamesFact`. */
  readonly valueFact: string;
  readonly updatedAt: string | null;
  readonly token: string;
  readonly saving: boolean;
  readonly error: string | null;
}

export interface OtherCredentialGroupState {
  readonly store: OtherCredentialStoreInfo;
  /** Already filtered against the active search query — mirrors
   *  `AccessTokenProviderGroupState.rows`'s exact contract in `use-access-tokens.hooks.ts`. */
  readonly rows: readonly OtherCredentialRowState[];
}

export interface OtherCredentialsController {
  /** One entry per {@link OTHER_CREDENTIAL_STORES} store whose category matches the active filter, in
   *  that fixed order — `undefined` until every store's first read has settled (success OR failure). */
  groups: readonly OtherCredentialGroupState[] | undefined;
  loadError: string | null;
  /** Configured items across all stores, regardless of query or category — pairs with
   *  `AccessTokensController.totalCount` so `AccessTokensTab.tsx` can report one combined count. */
  totalCount: number;
  /** Configured items across all stores that match the active search query, regardless of
   *  category — pairs with `AccessTokensController.matchCount` the same way. */
  matchCount: number;

  setDraftToken: (required: { key: string; value: string }, optional?: Record<string, never>) => void;
  replace: (row: OtherCredentialRowState) => Promise<void>;
  remove: (row: OtherCredentialRowState) => Promise<void>;

  t: Translate;
  /** A removal left something loaded in the running assistant until it restarts. */
  readonly restartRequired?: boolean;
}

  // Initial reads and copy refreshes share the existing readers and write lane. A late initial
  // read cannot replace the inventory reloaded after copy; this fixed store set is one fan-out.

export function useOtherCredentials({ port, t, locale, filter, hooks, deps }: {
  port: OtherCredentialsPort; t: Translate; locale: string; filter: { query: string; category: AccessTokenCategoryId };
  hooks: {
    useSerialWrites: () => { run: <T>(required: { task: () => Promise<T> }, optional?: { key?: string }) => Promise<T> };
    useContentRefreshSubscription: (required: { resource: string; onRefresh: () => void }) => void;
  };
  deps: {
    stores: readonly OtherCredentialStoreInfo[]; resource: string;
    formatCredentialHint: (required: { hint: CredentialTokenHint | null | undefined; locale: string }) => string;
    formatCredentialHints: (required: { hints: AdminExternalMcpServer["envTokenHints"]; locale: string }) => string;
    translateCredentialMessage: (required: { message: string; locale: string }) => string;
    credentialDraftError: (required: { value: string }, optional: { locale: string }) => string | null;
    envNamesFact: (required: { envNames: readonly string[] }, optional: { t: Translate }) => string;
    maskedTailFact: (required: { tail: string }) => string;
    mediaProviderCatalogFrom: (required: { body: { providers?: unknown } | null | undefined }) => readonly { id: string; label: string }[];
    mediaProviderLabel: (required: { providerId: string; catalog: readonly { id: string; label: string }[] }) => string;
    otherCredentialMatchesQuery: (required: { store: OtherCredentialStoreInfo; itemName: string | undefined; query: string }) => boolean;
    describeApiError: (required: { e: unknown; fallback: string }) => string;
    accessTokensLoadErrorMessage: (required: { locale: string; error: string }) => string;
    accessTokenSaveErrorMessage: (required: { locale: string; error: string }) => string;
  };
}, _optional = {}): OtherCredentialsController {
  const [storeStates, setStoreStates] = useState<Record<string, StoreState>>(() =>
    Object.fromEntries(deps.stores.map((store) => [store.id, operations.idleStoreState()]))
  );
  const [drafts, setDrafts] = useState<Record<string, { token: string; saving: boolean; error: string | null }>>({});

  const [restartRequired, setRestartRequired] = useState(false);
  const onRestartRequired = useCallback(() => setRestartRequired(true), []);
  const writes = hooks.useSerialWrites();
  const reloadStores = useCallback(() => {
    void writes.run({ task: () => Promise.all(deps.stores.map(store =>
      operations.refetchOneOrRecordFailure({ port, store, setStoreStates, t, locale, deps })
    )) });
  }, [writes, port, t, locale]);
  const fetchedRef = useRef(false);
  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    reloadStores();
  }, [reloadStores]);
  hooks.useContentRefreshSubscription({ resource: deps.resource, onRefresh: reloadStores });

  return { ...otherInventoryView({ stores: deps.stores, storeStates, drafts, filter, deps }),
    setDraftToken: input => setDraftToken({ ...input, setDrafts, locale, deps }),
    replace: row => writes.run({ task: () => replaceNow({ row, drafts, setDrafts, port, setStoreStates, t, locale, deps }) }),
    remove: row => writes.run({ task: () => removeNow({ row, setDrafts, port, setStoreStates, onRestartRequired, t, locale, deps }) }), restartRequired, t };
}

  // One lane for every Tier-2 write from this controller. Media writes now name exactly one provider
  // (PATCH/DELETE on its own row), so they no longer rebuild a shared map; the lane still keeps one
  // write and its refetch settled before the next starts, so the rows shown never interleave two
  // in-flight writes' results. Cross-session conflicts are the server's per-row writes' concern.

  function setDraftToken({ key, value, setDrafts, locale, deps }: { key: string; value: string; setDrafts: Dispatch<SetStateAction<Record<string, { token: string; saving: boolean; error: string | null }>>>; locale: string; deps: Parameters<typeof useOtherCredentials>[0]["deps"] }, _optional: Record<string, never> = {}): void {
    setDrafts((prev) => ({ ...prev, [key]: { token: value, saving: prev[key]?.saving ?? false, error: deps.credentialDraftError({ value }, { locale }) } }));
  }

  async function replaceNow({ row, drafts, setDrafts, port, setStoreStates, t, locale, deps }: Pick<Parameters<typeof useOtherCredentials>[0], "port" | "t" | "locale" | "deps"> & {
    row: OtherCredentialRowState;
    setDrafts: Dispatch<SetStateAction<Record<string, { token: string; saving: boolean; error: string | null }>>>;
    setStoreStates: Dispatch<SetStateAction<Record<string, operations.StoreState>>>;
  } & { drafts: Record<string, { token: string; saving: boolean; error: string | null }> }, _optional = {}): Promise<void> {
    const draft = drafts[row.key];
    const token = draft?.token ?? "";
    if (token === "" || !row.store.supportsReplace) return;
    const error = deps.credentialDraftError({ value: token }, { locale });
    if (error) { setDrafts(prev => ({ ...prev, [row.key]: { token, saving: false, error } })); return; }
    setDrafts((prev) => ({ ...prev, [row.key]: { token, saving: true, error: null } }));
    try {
      await operations.writeReplace({ port, storeId: row.store.id, itemId: row.itemId, apiKey: token });
      await operations.refetchOne({ port, store: row.store, setStoreStates, t, locale, deps });
      setDrafts((prev) => ({ ...prev, [row.key]: { token: "", saving: false, error: null } }));
    } catch (err) {
      setDrafts((prev) => ({ ...prev, [row.key]: { token, saving: false, error: operations.otherCredentialSaveErrorMessage({ err, t, locale, deps }) } }));
    }
  }

  async function removeNow({ row, setDrafts, port, setStoreStates, onRestartRequired, t, locale, deps }: Pick<Parameters<typeof useOtherCredentials>[0], "port" | "t" | "locale" | "deps"> & {
    row: OtherCredentialRowState;
    setDrafts: Dispatch<SetStateAction<Record<string, { token: string; saving: boolean; error: string | null }>>>;
    setStoreStates: Dispatch<SetStateAction<Record<string, operations.StoreState>>>;
    onRestartRequired: () => void;
  }, _optional = {}): Promise<void> {
    try {
      // Reported before the re-read, so a failing re-read cannot drop it.
      if ((await operations.writeRemove({ port, storeId: row.store.id, itemId: row.itemId })).restartRequired) onRestartRequired();
      await operations.refetchOne({ port, store: row.store, setStoreStates, t, locale, deps });
    } catch (err) {
      setDrafts((prev) => ({ ...prev, [row.key]: { token: prev[row.key]?.token ?? "", saving: false, error: operations.otherCredentialSaveErrorMessage({ err, t, locale, deps }) } }));
    }
  }

/** Counts include settled stores during the first load; groups wait for every store.
 * Filter once per store across all categories so category selection never changes the count. */
function otherInventoryView({ stores, storeStates, drafts, filter, deps }: {
  stores: readonly OtherCredentialStoreInfo[]; storeStates: Record<string, StoreState>;
  drafts: Parameters<typeof buildGroup>[0]["drafts"];
  filter: Parameters<typeof useOtherCredentials>[0]["filter"]; deps: Parameters<typeof useOtherCredentials>[0]["deps"];
}, _optional = {}) {
  const inventories = stores.map(store => {
    const items = storeStates[store.id]?.items;
    return { store, items, matched: items?.filter(item => deps.otherCredentialMatchesQuery({ store, itemName: item.name, query: filter.query })) };
  });
  const allSettled = inventories.every(({ items }) => items !== undefined);
  const groups = allSettled ? inventories.filter(({ store }) => accessTokenCategoryMatches({ rowCategory: store.category, activeCategory: filter.category })).map(({ store, matched: items }) => {
    // Settled stores always have an array, including a failed or empty inventory.
    if (!items) throw new Error(`credential store ${store.id} has no loaded items`);
    return buildGroup({ store, items, drafts });
  }) : undefined;
  return { groups, loadError: stores.map(store => storeStates[store.id]?.loadError).find(error => error) ?? null,
    totalCount: inventories.reduce((sum, { items }) => sum + (items?.length ?? 0), 0),
    matchCount: inventories.reduce((sum, { matched }) => sum + (matched?.length ?? 0), 0) };
}

/** Present the already matched rows without changing empty-store placeholders. */
function buildGroup(
  { store, items, drafts }: {
    store: OtherCredentialStoreInfo;
    items: readonly RawStoreItem[];
    drafts: Record<string, { token: string; saving: boolean; error: string | null }>;
  },
  _optional: Record<string, never> = {},
): OtherCredentialGroupState {
  const rows = items.map((item): OtherCredentialRowState => {
      const key = `${store.id}:${item.itemId}`;
      const draft = drafts[key];
      return {
        key,
        store,
        itemId: item.itemId,
        name: item.name,
        valueFact: item.valueFact,
        updatedAt: item.updatedAt,
        token: draft?.token ?? "",
        saving: draft?.saving ?? false,
        error: draft?.error ?? null,
      };
    });
  return { store, rows };
}

export function bindOtherCredentials({ hooks, deps }: {
  hooks: Parameters<typeof useOtherCredentials>[0]["hooks"] & { useLocaleHook: () => string };
  deps: Parameters<typeof useOtherCredentials>[0]["deps"] & {
    port: OtherCredentialsPort; translate: (required: { locale: string; key: string }) => string;
  };
}, _optional = {}) {
  return function useBoundOtherCredentials(filter: Parameters<typeof useOtherCredentials>[0]["filter"], _optional = {}): OtherCredentialsController {
    const locale = hooks.useLocaleHook();
    const t = (key: string): string => deps.translate({ locale: locale, key: key });
    return useOtherCredentials({ port: deps.port, t, locale, filter, hooks, deps });
  };
}
