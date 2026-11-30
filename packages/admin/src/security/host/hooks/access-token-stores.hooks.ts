import { useEffect, useRef, useState } from "react";
import type { AdminCustomCredentialSummary, AdminPublishCredentialSummary } from "../../api/security-api.types.js";
import type { AdminSourceControlCredentialSummary } from "../../../source-control/api/source-control-api.types.js";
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

export function useAccessTokenStores({ queries }: { queries: ReturnType<typeof useAccessTokenQueries> }, _optional = {}) {
  const { publishQuery, sourceControlQuery, customQuery } = queries;
  const [publishCredentials, setPublishCredentials] = useState<AccessTokenInventory<AdminPublishCredentialSummary>>({ status: "pending" });
  const [sourceControlCredentials, setSourceControlCredentials] = useState<AccessTokenInventory<AdminSourceControlCredentialSummary>>({ status: "pending" });
  const [customCredentials, setCustomCredentials] = useState<AccessTokenInventory<AdminCustomCredentialSummary>>({ status: "pending" });

  const publishSeededRef = useRef(false);
  useEffect(() => {
    if (publishSeededRef.current || publishQuery.status === "loading") return;
    if (publishQuery.status === "error") { publishSeededRef.current = true; setPublishCredentials({ status: "error" }); return; }
    if (!publishQuery.data) return;
    publishSeededRef.current = true;
    setPublishCredentials({ status: "ok", rows: publishQuery.data.credentials });
  }, [publishQuery.status, publishQuery.data]);

  const sourceControlSeededRef = useRef(false);
  useEffect(() => {
    if (sourceControlSeededRef.current || sourceControlQuery.status === "loading") return;
    if (sourceControlQuery.status === "error") { sourceControlSeededRef.current = true; setSourceControlCredentials({ status: "error" }); return; }
    if (!sourceControlQuery.data) return;
    sourceControlSeededRef.current = true;
    setSourceControlCredentials({ status: "ok", rows: sourceControlQuery.data.credentials });
  }, [sourceControlQuery.status, sourceControlQuery.data]);

  const customSeededRef = useRef(false);
  useEffect(() => {
    if (customSeededRef.current || customQuery.status === "loading") return;
    if (customQuery.status === "error") { customSeededRef.current = true; setCustomCredentials({ status: "error" }); return; }
    if (!customQuery.data) return;
    customSeededRef.current = true;
    setCustomCredentials({ status: "ok", rows: customQuery.data.credentials });
  }, [customQuery.status, customQuery.data]);

  return { publishCredentials, setPublishCredentials, sourceControlCredentials, setSourceControlCredentials, customCredentials, setCustomCredentials };
}
