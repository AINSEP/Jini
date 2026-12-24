// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ProviderSettingField } from "../PluginProviderSettingField.js";

describe("ProviderSettingField", () => {
  it("uses the stylesheet classes on the provider control and its label", () => {
    const { container } = render(<ProviderSettingField
      field={{ name: "address", label: "Address", secret: false, saved: false, required: true, allowCustom: true, options: [{ value: "https://default.example", label: "Default" }] }}
      id="address" value="https://custom.example" onChange={vi.fn()} handle="provider-setting-address" pluginName="Demo" t={(key) => key} />);
    expect(screen.getByLabelText("Custom Address")).toHaveClass("jini-admin-provider-settings-custom");
    expect(container.querySelector(".jini-admin-provider-settings-field .jini-admin-provider-settings-required")).toBeVisible();
  });

  it("renders a secret setting through a host input and no AdminKitProvider", () => {
    render(<ProviderSettingField field={{ name: "token", label: "Token", secret: true, saved: false, required: true }}
      id="token" value="" onChange={vi.fn()} handle="provider-setting-token" pluginName="Demo" t={(key) => key}
      SecretInputComponent={({ toggleLabels }) => <input aria-label={toggleLabels?.show} />} />);

    expect(screen.getByLabelText("Show Token")).toBeInTheDocument();
  });
});
