// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ProviderSettingField } from "../PluginProviderSettingField.js";

describe("ProviderSettingField", () => {
  it("renders a secret setting through a host input and no AdminKitProvider", () => {
    render(<ProviderSettingField field={{ name: "token", label: "Token", secret: true, saved: false, required: true }}
      id="token" value="" onChange={vi.fn()} handle="provider-setting-token" pluginName="Demo" t={(key) => key}
      SecretInputComponent={({ toggleLabels }) => <input aria-label={toggleLabels?.show} />} />);

    expect(screen.getByLabelText("Show Token")).toBeInTheDocument();
  });
});
