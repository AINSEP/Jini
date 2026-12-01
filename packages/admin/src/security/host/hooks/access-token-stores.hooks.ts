import { useEffect, useRef, useState } from "react";
import type { useAccessTokenQueries } from "./access-token-queries.hooks.js";

interface AccessTokenInventory<T> {
  status: "pending" | "ok" | "error";
  rows?: T[];
  /** Row mutations preserve this flag: only a full successful inventory read clears it. */
  stale?: boolean;
}

export function settleAccessTokenInventory<T>({ previous, result }: {
  previous: AccessTokenInventory<T>; result: PromiseSettledResult<{ credentials: T[] }>;
}, _optional = {}): AccessTokenInventory<T> {
  if (result.status === "fulfilled") return { status: "ok", rows: result.value.credentials };
  // Owner decision 2026-11-30: keep the last successful inventory on refresh failure, labelled
  // stale alongside the reload error. An unavailable first load must never look like an empty one.
  return previous.status === "ok" ? { ...previous, stale: true } : { status: "error" };
}

/** Each query seeds exactly once, including a terminal error with no data. */
function useSeededInventory<T>({ query }: { query: { status: string; data: { credentials: T[] } | undefined } }, _optional = {}) {
  const [inventory, setInventory] = useState<AccessTokenInventory<T>>({ status: "pending" });
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || query.status === "loading") return;
    if (query.status === "error") { seeded.current = true; setInventory({ status: "error" }); return; }
    if (!query.data) return;
    seeded.current = true;
    setInventory({ status: "ok", rows: query.data.credentials });
  }, [query.status, query.data]);
  return [inventory, setInventory] as const;
}

export function useAccessTokenStores({ queries }: { queries: ReturnType<typeof useAccessTokenQueries> }, _optional = {}) {
  const [publishCredentials, setPublishCredentials] = useSeededInventory({ query: queries.publishQuery });
  const [sourceControlCredentials, setSourceControlCredentials] = useSeededInventory({ query: queries.sourceControlQuery });
  const [customCredentials, setCustomCredentials] = useSeededInventory({ query: queries.customQuery });
  return { publishCredentials, setPublishCredentials, sourceControlCredentials, setSourceControlCredentials, customCredentials, setCustomCredentials };
}
