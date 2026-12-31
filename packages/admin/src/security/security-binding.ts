import { createDictionaryTranslator, type DictionaryTranslator, type LocaleDictionary, interpolate, localeEntry } from "@jini-ai/core/text";

import { bindDictionaryNames } from "../core/bind-dictionary-names.js";
/** What `createSecurityDictionary` returns: the translator plus the helpers that name the product. */
export interface SecurityDictionary {
  t: DictionaryTranslator;
  copyKeysUpgradeMessage: (args: { site: string; t: (key: string) => string }, _options?: object) => string;
  removeDialogTitle: (args: { locale: string; name: string }, _options?: object) => string;
  removeDialogBody: (args: { locale: string; credentialLabel: string; vendor: string }, _options?: object) => string;
  otherCredentialRemoveDialogBody: (args: { locale: string; store: { id: string; purposeLabel: string } }, _options?: object) => string;
}

/** The host binds its commonDictionary and product name once. `t` is the bound translator; the four helpers beside it
 *  are the copy that names the product inside a template or a lookup key, so they close over `productName`. */
export function bindSecurityDictionary(
  { dictionary, dialogs }: { dictionary: LocaleDictionary; dialogs: Record<string, Dialog> },
  { commonDictionary, productName }: { commonDictionary: LocaleDictionary; productName: string },
  _optional = {},
): SecurityDictionary {
  const featureDictionary = bindDictionaryNames({ dictionary, names: { productName } });
  const bindName = (text: string): string => text.split("{productName}").join(productName);
  return {
    t: createDictionaryTranslator({ featureDictionary }, { commonDictionary }),
    copyKeysUpgradeMessage,
    removeDialogTitle,
    removeDialogBody,
    otherCredentialRemoveDialogBody,
  };

  /** One complete template preserves the reviewed upgrade instruction. */
  function copyKeysUpgradeMessage({ site, t }: { site: string; t: (key: string) => string }, _options = {}): string {
    return interpolate({ template: t(bindName("Start {site} once in {productName} to upgrade it, then copy.")), vars: { site } });
  }

  /** The Remove confirm dialog's three pieces of copy (`rules.ts`'s own "Remove from {productName}, never
   *  Revoke" load-bearing constraint — `development/todos.md:1208`) — kept as templates rather than
   *  built from `t()` fragments plus raw JSX spans, since the load-bearing FACT here (removing here
   *  does not revoke there) is exactly the kind of sentence that must not fragment across a
   *  flat-dictionary boundary and risk a future translator reordering it into something that drops or
   *  inverts the claim. */
  function removeDialogTitle({ locale, name }: { locale: string; name: string }, _options = {}): string {
    return interpolate({ template: bindName(localeEntry({ table: dialogs, locale }).REMOVE_DIALOG_TITLE_TEMPLATE), vars: { name } });
  }

  /** Two placeholders, not one: `{credentialLabel}` (what the saved row is FOR — `AccessTokenProviderInfo.label`,
   *  e.g. "GitHub Pages") and `{vendor}` (who actually issues/revokes it — `AccessTokenProviderInfo.vendorLabel`,
   *  e.g. "GitHub"). Collapsing both into one `{provider}` placeholder was the owner-reported bug: this
   *  sentence told an operator to revoke "on GitHub Pages", which has no revoke console of its own. See
   *  `rules.ts`'s `AccessTokenProviderInfo.vendorLabel` doc for the full reasoning. */
  function removeDialogBody({ locale, credentialLabel, vendor }: { locale: string; credentialLabel: string; vendor: string }, _options = {}): string {
    return interpolate({ template: bindName(localeEntry({ table: dialogs, locale }).REMOVE_DIALOG_BODY_TEMPLATE), vars: { credentialLabel, vendor } });
  }

  /** The Tier-2 Remove dialog's body, per store — the non-replaceable `external-mcp` store gets its own
   *  wording (above), the other three keep {@link removeDialogBody} with `purposeLabel` for both
   *  placeholders, exactly as before (Tier 2 has no vendor/destination split — its deep links go to
   *  {productName}'s own screens). @complexity O(1). */
  function otherCredentialRemoveDialogBody({ locale, store }: { locale: string; store: { id: string; purposeLabel: string } }, _options = {}): string {
    if (store.id === "external-mcp") return localeEntry({ table: dialogs, locale }).REMOVE_DIALOG_EXTERNAL_MCP_BODY;
    return removeDialogBody({ locale, credentialLabel: store.purposeLabel, vendor: store.purposeLabel });
  }
}

/** The Remove confirm dialog's three pieces of copy (`rules.ts`'s own "Remove from {productName}, never
 *  Revoke" load-bearing constraint — `development/todos.md:1208`) — kept as templates rather than
 *  built from `t()` fragments plus raw JSX spans, since the load-bearing FACT here (removing here
 *  does not revoke there) is exactly the kind of sentence that must not fragment across a
 *  flat-dictionary boundary and risk a future translator reordering it into something that drops or
 *  inverts the claim. */


/** Two placeholders, not one: `{credentialLabel}` (what the saved row is FOR — `AccessTokenProviderInfo.label`,
 *  e.g. "GitHub Pages") and `{vendor}` (who actually issues/revokes it — `AccessTokenProviderInfo.vendorLabel`,
 *  e.g. "GitHub"). Collapsing both into one `{provider}` placeholder was the owner-reported bug: this
 *  sentence told an operator to revoke "on GitHub Pages", which has no revoke console of its own. See
 *  `rules.ts`'s `AccessTokenProviderInfo.vendorLabel` doc for the full reasoning. */


/** `external-mcp`'s Remove body — the shared {@link removeDialogBody} does not fit: there is no
 *  vendor console to revoke on, and what is lost (a sealed OAuth secret the read API never returns)
 *  cannot be restored. This sentence guards an unrecoverable delete, so every supported locale
 *  needs its own translation. */
type Dialog = typeof import('../locales/security/en.js').dialog;
