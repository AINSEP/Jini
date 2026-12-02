import { useState, type ComponentProps } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Translate } from "@jini-ai/core/text";
import { bindSecurity, type SecurityBindingProps } from "../Security.js";
import { createSecurityPanelFactory, type SecurityPanelBindings } from "../security-panel-bindings.js";

afterEach(cleanup);

type SiteKeyProps = Required<Pick<SecurityBindingProps, "useSiteKeyHook" | "useAdminLocaleHook">> & { copy: { envVarName: string } };
type Port = { save: () => void };
type Bindings = SecurityPanelBindings<SiteKeyProps, Port, Port>;

function DraftToken(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(value => value + 1)}>{`Draft ${count}`}</button>;
}

function fixture() {
  const useOtherCredentialsHook = vi.fn<Bindings["hooks"]["useOtherCredentialsHook"]>();
  const AccessTokens = vi.fn((_props: ComponentProps<Bindings["kit"]["AccessTokens"]>) => <DraftToken />);
  const SiteKey = vi.fn((_props: SiteKeyProps) => null);
  const Totp = ({ port, translate }: { port: Port; translate: Translate }) => <button onClick={port.save}>{translate("Authenticator")}</button>;
  const Passkeys = ({ port, translate }: { port: Port; translate: Translate }) => <button onClick={port.save}>{translate("Passkeys")}</button>;
  const RecoveryCodes = ({ t }: { t: Translate }) => <p>{t("Recovery")}</p>;
  const ports = { totp: { save: vi.fn() }, passkeys: { save: vi.fn() } };
  const copy = { envVarName: "FIXTURE_SITE_KEY" };
  const createPanels = createSecurityPanelFactory({ hooks: { useOtherCredentialsHook },
    kit: { AccessTokens, SiteKey, Totp, Passkeys, RecoveryCodes }, siteKeyProps: { copy }, ports });
  const hooks = { useSiteKeyHook: vi.fn<SiteKeyProps["useSiteKeyHook"]>(), useAdminLocaleHook: () => "fr" };
  return { createPanels, hooks, useOtherCredentialsHook, AccessTokens, SiteKey, RecoveryCodes, ports, copy };
}

test("an omitted access-token override preserves the tab's bound default and injects the other-store hook", () => {
  const f = fixture();
  const panels = f.createPanels(f.hooks);
  render(<panels.AccessTokens />);
  expect(f.AccessTokens.mock.calls[0]?.[0]).toEqual({ useOtherCredentialsHook: f.useOtherCredentialsHook });
  expect("useAccessTokensHook" in f.AccessTokens.mock.calls[0]![0]).toBe(false);
});

test("token, site-key and locale overrides reach the supplied components with unchanged host copy", () => {
  const f = fixture();
  const useAccessTokensHook = vi.fn<NonNullable<SecurityBindingProps["useAccessTokensHook"]>>();
  const panels = f.createPanels({ ...f.hooks, useAccessTokensHook });
  render(<><panels.AccessTokens /><panels.SiteKey /></>);
  expect(f.AccessTokens.mock.calls[0]?.[0]).toEqual({ useAccessTokensHook, useOtherCredentialsHook: f.useOtherCredentialsHook });
  expect(f.SiteKey.mock.calls[0]?.[0]).toEqual({ ...f.hooks, copy: f.copy });
  expect(f.SiteKey.mock.calls[0]?.[0].copy).toBe(f.copy);
});

test("auth panels use the injected ports and translator and preserve the supplied recovery component", () => {
  const f = fixture();
  const panels = f.createPanels(f.hooks);
  const translate: Translate = key => `fr:${key}`;
  const view = render(<><panels.Totp translate={translate} /><panels.Passkeys translate={translate} /><panels.RecoveryCodes t={translate} /></>);
  fireEvent.click(view.getByRole("button", { name: "fr:Authenticator" }));
  fireEvent.click(view.getByRole("button", { name: "fr:Passkeys" }));
  expect(f.ports.totp.save).toHaveBeenCalledOnce();
  expect(f.ports.passkeys.save).toHaveBeenCalledOnce();
  expect(view.getByText("fr:Recovery")).toBeTruthy();
  expect(panels.RecoveryCodes).toBe(f.RecoveryCodes);
});

test("the bound page preserves panel state across ordinary parent renders", () => {
  const f = fixture();
  const Bound = bindSecurity({
    hooks: { ...f.hooks, useSecurityPermissionsHook: () => ({ canManageSiteKey: false }), useAccessTokensHook: vi.fn() },
    kit: { TabBar: () => null, AccessTokensIcon: () => null, SiteKeyIcon: () => null },
    deps: { createPanels: f.createPanels, copy: { t: ({ key }) => key, headerHandleLabel: "Header", accessTokensHandleLabel: "Tokens" }, onTabChange: vi.fn() },
  });
  const view = render(<Bound />);
  fireEvent.click(view.getByRole("button", { name: "Draft 0" }));
  view.rerender(<Bound />);
  expect(view.getByRole("button", { name: "Draft 1" })).toBeTruthy();
});
