import { expect, it, vi } from "vitest";
import type { SetStateAction } from "react";
import type { AdminPublishCredentialProviderId, AdminPublishCredentialSummary } from "@jini-ai/core/contracts/site/api-security-api-types";
import { selectCredential } from "../hooks/publish-credential-selection.js";
import type { SelectionState } from "../hooks/use-publish-credentials.hooks.js";

type Args = Parameters<typeof selectCredential>[0];
type Selections = Partial<Record<AdminPublishCredentialProviderId, SelectionState>>;

const summary = (id: string, isDefault: boolean): AdminPublishCredentialSummary => ({
  credentialType: "vendor", worksFor: ["docs"], id, providerId: "docs", label: id, configured: true, isDefault,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", accountLabel: null,
});

function harness({ listFails }: { listFails: boolean }) {
  const promoted = summary("fresh", true);
  let credentials: AdminPublishCredentialSummary[] | undefined;
  let selections: Selections = {};
  const listCredentials = vi.fn<Args["port"]["listCredentials"]>(async () => {
    if (listFails) throw new Error("list offline");
    return { credentials: [promoted], executionMode: "hosted-api-only" };
  });
  const updateCredential = vi.fn<Args["port"]["updateCredential"]>(async () => promoted);
  const unused = async () => { throw new Error("not part of a selection"); };
  const args: Args = {
    providerId: "docs", credentialId: "fresh", credentials: undefined, locale: "en",
    selectingRef: { current: new Set() },
    setCredentials: (next: SetStateAction<AdminPublishCredentialSummary[] | undefined>) => { credentials = typeof next === "function" ? next(credentials) : next; },
    setSelections: (next: SetStateAction<Selections>) => { selections = typeof next === "function" ? next(selections) : next; },
    port: { listCredentials, updateCredential, createCredential: unused, deleteCredential: unused, verifyCredential: unused },
    deps: {
      classifyCredentialSubmitError: () => ({ kind: "generic" }), credentialDraftError: () => null, translateCredentialMessage: ({ message }) => message,
      describeApiError: ({ fallback }) => fallback, publishCredentialSaveErrorMessage: ({ error }) => error, publishCredentialsLoadErrorMessage: ({ error }) => error,
      publishCredentialSelectErrorMessage: ({ error }) => error, publishCredentialVerifyErrorMessage: ({ error }) => error,
    },
  };
  return { args, promoted, updateCredential, listCredentials, read: () => ({ credentials, selections }) };
}

it("promotes a key chosen before the saved list has loaded, keeping the server's promoted row when the re-read fails", async () => {
  const h = harness({ listFails: true });
  await selectCredential(h.args);
  expect(h.updateCredential.mock.calls).toEqual([[{ id: "fresh", input: { isDefault: true } }]]);
  expect(h.listCredentials).toHaveBeenCalledTimes(1);
  // No list was loaded, so the promotion is applied to an empty list: only a later re-read can add rows.
  expect(h.read()).toEqual({ credentials: [], selections: { docs: { pendingId: null, error: null } } });
  expect(h.args.selectingRef.current.size).toBe(0);
});

it("adopts the re-read list after a promotion made before the list loaded", async () => {
  const h = harness({ listFails: false });
  await selectCredential(h.args);
  expect(h.read()).toEqual({ credentials: [h.promoted], selections: { docs: { pendingId: null, error: null } } });
});
