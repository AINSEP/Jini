import { expect, it, vi } from "vitest";
import type { AdminPublishCredentialSummary } from "@jini-ai/core/contracts/site/api-security-api-types";
import { blankRowFormState } from "../hooks/publish-credential-draft.js";
import { save, verify } from "../hooks/publish-credential-writes.js";

type SaveArgs = Parameters<typeof save>[0];
const clearedRow = { values: {}, saving: false, error: null, verifying: false, verification: undefined, verifyError: null, verifiedCredentialId: null };
const summary: AdminPublishCredentialSummary = { id: "docs-key", providerId: "docs", label: "default", configured: true, isDefault: true,
  credentialType: "vendor", worksFor: ["docs"], accountLabel: "saved-account", createdAt: "2026-11-01", updatedAt: "2026-11-02" };

function writeFixture({ credentials }: { credentials: SaveArgs["credentials"] }) {
  let saved = credentials;
  let forms: SaveArgs["formStates"] = { docs: { ...blankRowFormState(), values: { token: "entered-token" } } };
  const createCredential = vi.fn<SaveArgs["port"]["createCredential"]>().mockResolvedValue(summary);
  const updateCredential = vi.fn<SaveArgs["port"]["updateCredential"]>().mockResolvedValue(summary);
  const verifyCredential = vi.fn<SaveArgs["port"]["verifyCredential"]>().mockResolvedValue({ status: "valid", message: "accepted", checkedAt: "2026-11-03" });
  const state: SaveArgs = {
    providerId: "docs", credentials, formStates: forms, savingRef: { current: new Set() },
    targets: [{ id: "docs", label: "Docs", configFields: [], credential: { tokenField: "token", fields: [{ name: "token", label: "Token", required: true }] } }],
    locale: "en", t: key => key,
    port: { createCredential, updateCredential, verifyCredential, listCredentials: vi.fn(), deleteCredential: vi.fn() },
    setCredentials: update => { saved = typeof update === "function" ? update(saved) : update; },
    setFormStates: update => { forms = typeof update === "function" ? update(forms) : update; },
    deps: { credentialDraftError: () => null, classifyCredentialSubmitError: () => ({ kind: "generic" }),
      translateCredentialMessage: ({ message }) => message, describeApiError: ({ fallback }) => fallback,
      publishCredentialSaveErrorMessage: ({ error }) => error, publishCredentialsLoadErrorMessage: ({ error }) => error,
      publishCredentialSelectErrorMessage: ({ error }) => error, publishCredentialVerifyErrorMessage: ({ error }) => error },
  };
  return { state, createCredential, updateCredential, verifyCredential, read: () => ({ credentials: saved, forms }) };
}

it("saving before credential bootstrap initializes the list and leaves verification unset when the response has none", async () => {
  const f = writeFixture({ credentials: undefined });
  await save(f.state);
  expect(f.createCredential).toHaveBeenCalledExactlyOnceWith({ label: "default", connection: { providerId: "docs", token: "entered-token" } });
  expect(f.read()).toEqual({ credentials: [summary], forms: { docs: clearedRow } });
  expect(f.state.savingRef.current.size).toBe(0);
});

it("a replacement changes only its own saved row and preserves a stored label when verification has no label", async () => {
  const other = { ...summary, id: "other", providerId: "archive" };
  const old = { ...summary, updatedAt: "2026-01-01" };
  const f = writeFixture({ credentials: [old, other] });
  await save(f.state);
  expect(f.updateCredential).toHaveBeenCalledExactlyOnceWith({ id: "docs-key", input: { connection: { providerId: "docs", token: "entered-token" } } });
  expect(f.read().credentials).toEqual([summary, other]);
  await verify({ ...f.state, credentials: f.read().credentials });
  expect(f.read().credentials).toEqual([summary, other]);
  expect(f.verifyCredential).toHaveBeenCalledExactlyOnceWith({ id: "docs-key" });
  expect(f.read().forms.docs).toMatchObject({ verifying: false, verification: { status: "valid", message: "accepted", checkedAt: "2026-11-03" }, verifyError: null });
});

it("verification before any credential list has loaded is a no-op", async () => {
  const f = writeFixture({ credentials: undefined });
  await verify(f.state);
  expect(f.verifyCredential).not.toHaveBeenCalled();
  expect(f.read().credentials).toBeUndefined();
  expect(f.read().forms.docs).toEqual({ ...clearedRow, values: { token: "entered-token" } });
});

it("verification refuses a cleared live inventory without restoring its stale saved row", async () => {
  const f = writeFixture({ credentials: [summary] });
  f.state.deps.describeApiError = ({ e, fallback }) => e instanceof Error ? e.message : fallback;
  f.verifyCredential.mockResolvedValue({ status: "valid", message: "accepted", checkedAt: "2026-11-03", accountLabel: "new-account" });
  // The exported write helper receives a captured selection and a separately owned live setter.
  f.state.setCredentials(undefined);
  await verify(f.state);
  expect(f.verifyCredential).toHaveBeenCalledExactlyOnceWith({ id: "docs-key" });
  expect(f.read()).toEqual({ credentials: undefined, forms: { docs: {
    ...clearedRow, values: { token: "entered-token" }, verifiedCredentialId: "docs-key",
    verifyError: "publish credentials disappeared during verification",
  } } });
});
