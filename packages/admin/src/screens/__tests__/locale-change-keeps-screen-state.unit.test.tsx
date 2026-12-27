// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider, useI18n } from "@jini-ai/ui";
import { afterEach, expect, it } from "vitest";
import { AdminKitProvider } from "../../react/kit.js";
import { fakeAdminKit } from "../../react/testing-kit.js";
import { bindProviders, type ProvidersProps } from "../providers/Providers.js";

afterEach(cleanup);

it("keeps what the operator typed and moves the provider to the new locale", async () => {
  const user = userEvent.setup();
  function Body() {
    return <label>Draft ({useI18n().locale})<input /></label>;
  }
  let locale = "en";
  const Bound = bindProviders({
    kit: { TabBar: () => null, I18nProvider, ExternalMcpSettingsPanel: () => null, AlwaysAllowPanel: () => null,
      McpServer: () => null, Webhooks: () => null, ComingSoonPanel: () => null },
    hooks: { useAdminThemeBoundary: () => ({}), useAdminLocale: () => locale } as unknown as Parameters<typeof bindProviders>[0]["hooks"],
    deps: { dictionaries: {}, t: ({ key }) => key } as ProvidersProps["deps"],
  });
  const adminKit = fakeAdminKit({ hooks: { useI18n } });
  const screenAt = () => <AdminKitProvider kit={adminKit}>
    <Bound tabs={[{ id: "mine", label: "Mine", render: () => <Body /> }]} chrome="panel" />
  </AdminKitProvider>;
  const view = render(screenAt());
  await user.type(screen.getByRole("textbox"), "unsaved");

  locale = "fr";
  view.rerender(screenAt());

  expect(screen.getByRole("textbox")).toHaveValue("unsaved");
  expect(screen.getByText(/Draft \(fr\)/)).toBeInTheDocument();
});
