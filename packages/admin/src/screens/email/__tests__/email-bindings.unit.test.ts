import { expect, it, vi } from "vitest";
import { createEmailNavigate } from "../Email.hooks.js";
import { createEmailProviderLabel } from "../EmailProviderTab.hooks.js";
import type { MailProviderConfiguration } from "../email-api.types.js";

it("replaces the Email route with the chosen section encoded independently of its tab", () => {
  const navigate = vi.fn();
  const select = createEmailNavigate({ deps: { routePath: "/mail", tabKey: "section", partKey: "item", navigate } });
  select({ tabId: "overview", part: null });
  select({ tabId: "providers", part: "smtp/one & two" });
  expect(navigate.mock.calls).toEqual([
    [{ routePath: "/mail?section=overview" }, { replace: true }],
    [{ routePath: "/mail?section=providers&item=smtp%2Fone%20%26%20two" }, { replace: true }],
  ]);
});

it("prefers a configured provider label and preserves unrecognized IDs and localized None", () => {
  const configured: MailProviderConfiguration = {
    id: "local", label: "Capture on this machine", origin: "core", hosted: false, lanes: [],
    capabilities: { feedback: false, domainVerification: false },
    credential: { required: false, saved: false }, selectable: true, setup: { fields: [] },
  };
  const label = createEmailProviderLabel({ locale: "es", providers: [configured] });
  expect(label("local")).toBe("Capture on this machine");
  expect(label("legacy-provider")).toBe("legacy-provider");
  expect(label(null)).toBe("Ninguno");
});
