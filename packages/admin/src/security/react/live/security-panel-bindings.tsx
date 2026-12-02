import type { ComponentType } from "react";
import type { Translate } from "@jini-ai/core/text";
import type { AccessTokensTabBindings } from "../../host/AccessTokensTab.js";
import type { SecurityBindingProps, SecurityProps } from "./Security.js";

type SiteKeyHooks = Required<Pick<SecurityBindingProps, "useSiteKeyHook" | "useAdminLocaleHook">>;
type PanelHooks = SiteKeyHooks & Pick<SecurityBindingProps, "useAccessTokensHook">;
type AccessTokensPanelProps = Pick<SecurityBindingProps, "useAccessTokensHook"> & Pick<AccessTokensTabBindings["hooks"], "useOtherCredentialsHook">;

export interface SecurityPanelBindings<SiteKeyProps extends SiteKeyHooks, TotpPort, PasskeysPort> {
  hooks: Pick<AccessTokensTabBindings["hooks"], "useOtherCredentialsHook">;
  kit: {
    AccessTokens: ComponentType<AccessTokensPanelProps>;
    SiteKey: ComponentType<SiteKeyProps>;
    Totp: ComponentType<{ port: TotpPort; translate: Translate }>;
    Passkeys: ComponentType<{ port: PasskeysPort; translate: Translate }>;
    RecoveryCodes: SecurityProps["panels"]["RecoveryCodes"];
  };
  siteKeyProps: Omit<SiteKeyProps, keyof SiteKeyHooks>;
  ports: { totp: TotpPort; passkeys: PasskeysPort };
}

/** Assemble panels without coupling the admin page to a credential store or an auth provider.
 * The page memoizes this factory's result, so changing an injected hook remounts the affected
 * panel while ordinary page renders preserve its component identity and in-memory drafts. */
export function createSecurityPanelFactory<SiteKeyProps extends SiteKeyHooks, TotpPort, PasskeysPort>(
  { hooks, kit, siteKeyProps, ports }: SecurityPanelBindings<SiteKeyProps, TotpPort, PasskeysPort>,
  _optional: Record<string, never> = {},
): (required: PanelHooks, optional?: Record<string, never>) => SecurityProps["panels"] {
  return function createPanels({ useAccessTokensHook, useSiteKeyHook, useAdminLocaleHook }: PanelHooks, _optional: Record<string, never> = {}): SecurityProps["panels"] {
    const { AccessTokens, SiteKey, Totp, Passkeys, RecoveryCodes } = kit;
    // Omit removes exactly these two required hooks; the merged object restores the full props.
    const siteKey = { ...siteKeyProps, useSiteKeyHook, useAdminLocaleHook } as SiteKeyProps;
    return {
      AccessTokens: () => <AccessTokens {...(useAccessTokensHook === undefined ? {} : { useAccessTokensHook })} useOtherCredentialsHook={hooks.useOtherCredentialsHook} />,
      SiteKey: () => <SiteKey {...siteKey} />,
      Totp: ({ translate }) => <Totp port={ports.totp} translate={translate} />,
      Passkeys: ({ translate }) => <Passkeys port={ports.passkeys} translate={translate} />,
      RecoveryCodes,
    };
  };
}
