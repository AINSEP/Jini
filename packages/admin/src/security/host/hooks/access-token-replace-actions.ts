import { withoutUndefined } from "@jini-ai/core/records";
import { customCredentialReplaceReadyToSave, accessTokenWorksForChanged, buildCustomCredentialUpdatePatch, customCredentialNameTaken } from "../../custom-credential-forms.js";
import { accessTokenDuplicateNameMessage } from "../../security-i18n.js";
import { accessTokenNameTaken, type AccessTokenRow } from "../../access-token-rows.js";
import { type AccessTokenFormFields, type AccessTokenProviderInfo, accessTokenProviderInfo, accessTokenRowProviderInfo } from "../../access-token-providers.js";
import type { AccessTokenActionContext } from "./access-token-actions.js";
import { blankDraft, existingTokenDraft, IDLE } from "./access-token-state.hooks.js";
import { writeCredential, accessTokenSubmitErrorMessage } from "./access-token-store-operations.js";
import { mergeCredential } from "./access-token-actions.js";

interface Replacement { context: AccessTokenActionContext; row: AccessTokenRow; fields: AccessTokenFormFields }

/** Custom names are unique within their storage scope; catalog names within their provider. */
function replacementNameTaken({ context, row, fields }: Replacement, _optional = {}): boolean {
  const rows = context.rows ?? [];
  return row.kind === "custom"
    ? customCredentialNameTaken({ rows: rows.filter(candidate => candidate.scope === row.scope), name: fields.name }, { excludeId: row.id })
    : accessTokenNameTaken({ rows, ref: fields.ref, name: fields.name }, { excludeId: row.id });
}

/** Custom updates preserve the latest attachment facts and prefill the server's saved username. */
async function saveCustomReplacement({ context, row, fields }: Replacement, _optional = {}): Promise<void> {
  const { setCustomCredentials } = context.stores;
  const { setExistingDrafts, setExistingBusy } = context.drafts;
  const result = await context.args.port.custom.update({ id: row.id, input: buildCustomCredentialUpdatePatch({
    fields, nameChanged: fields.name.trim() !== row.name.trim(), hasToken: fields.token.trim() !== "", currentUsername: row.username,
  }, { currentWorksFor: row.worksFor }) });
  setCustomCredentials(prev => ({ ...prev, status: "ok", rows: (prev.rows ?? []).map(item => item.id === result.id
    ? { ...result, ...withoutUndefined({ source: { usedBy: item.usedBy, usedByThisSite: item.usedByThisSite } }) } : item) }));
  // The response owns username precedence, including blank-to-preserve connection updates.
  setExistingDrafts(prev => ({ ...prev, [row.id]: { ...blankDraft(), name: fields.name.trim(), username: result.username ?? "", worksFor: result.worksFor } }));
  setExistingBusy(prev => ({ ...prev, [row.id]: IDLE }));
}

/** Catalog writes keep the provider-specific connection builder and the row's username prefill. */
async function saveCatalogReplacement({ context, row, fields, info }: Replacement & { info: AccessTokenProviderInfo }, _optional = {}): Promise<void> {
  const { port, deps } = context.args;
  const { buildCredentialConnectionInput, buildSourceControlConnectionInput, buildAccessTokenUpdatePatch } = deps;
  const { setExistingDrafts, setExistingBusy } = context.drafts;
  const patch = buildAccessTokenUpdatePatch({ deps: { buildCredentialConnectionInput, buildSourceControlConnectionInput, accessTokenWorksForChanged }, fields,
    nameChanged: fields.name.trim() !== row.name.trim(), hasToken: fields.token.trim() !== "", info }, { currentWorksFor: row.worksFor });
  const result = await writeCredential({ port, kind: row.kind, mode: { type: "update", id: row.id }, patch });
  mergeCredential({ context, kind: row.kind, result, isNew: false });
  // Catalog responses have no username; retain the row's prefill for future provider support.
  setExistingDrafts(prev => ({ ...prev, [row.id]: { ...blankDraft(), name: fields.name.trim(), username: row.username ?? "", worksFor: "worksFor" in result ? result.worksFor : [] } }));
  setExistingBusy(prev => ({ ...prev, [row.id]: IDLE }));
}

/** Shared replacement checks and failure handling; each store keeps its own write policy. */
export async function replaceToken({ context, row }: { context: AccessTokenActionContext; row: AccessTokenRow }, _optional: Record<string, never> = {}): Promise<void> {
  const { deps, t, locale } = context.args;
  const { credentialDraftError, requiredFieldsFilled, accessTokenExistingRowReadyToSave, ACCESS_TOKEN_PROVIDER_COPY } = deps;
  const { providers } = context.queries;
  const { existingDrafts, setExistingBusy } = context.drafts;
  const fields: AccessTokenFormFields = { ref: { kind: row.kind, providerId: row.providerId }, ...existingTokenDraft({ row, draft: existingDrafts[row.id] }) };
  // Keep catalog lookup before validation and custom info construction after it, as before.
  const catalogInfo = row.kind === "custom" ? undefined : accessTokenProviderInfo({ providers, copy: ACCESS_TOKEN_PROVIDER_COPY, ref: fields.ref });
  const error = credentialDraftError({ value: fields.token }, { locale });
  if (error) { setExistingBusy(prev => ({ ...prev, [row.id]: { saving: false, error } })); return; }
  const info = catalogInfo ?? accessTokenRowProviderInfo({ providers, copy: ACCESS_TOKEN_PROVIDER_COPY, row });
  if (!accessTokenExistingRowReadyToSave({ deps: { requiredFieldsFilled, accessTokenWorksForChanged, customCredentialReplaceReadyToSave }, SOURCE_CONTROL: "source-control", fields, row, info })) return;
  const providerLabel = () => row.kind === "custom" ? t("this workspace") : info.label;
  if (replacementNameTaken({ context, row, fields })) {
    setExistingBusy(prev => ({ ...prev, [row.id]: { saving: false, error: accessTokenDuplicateNameMessage({ locale, name: fields.name.trim(), provider: providerLabel() }) } }));
    return;
  }
  setExistingBusy(prev => ({ ...prev, [row.id]: { saving: true, error: null } }));
  try {
    if (row.kind === "custom") await saveCustomReplacement({ context, row, fields });
    else await saveCatalogReplacement({ context, row, fields, info });
  } catch (err) {
    setExistingBusy(prev => ({ ...prev, [row.id]: { saving: false, error: accessTokenSubmitErrorMessage({ deps, err, t, locale, providerLabel: providerLabel(), attemptedName: fields.name }) } }));
  }
}
