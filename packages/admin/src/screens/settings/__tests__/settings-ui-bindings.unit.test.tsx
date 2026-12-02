// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { bindSettingsAboutPanel, createSettingsUiKitAdapters } from "../settings-ui-bindings.js";

afterEach(cleanup);

it("shows an injected version and translated explanation without updater controls", () => {
  const About = bindSettingsAboutPanel({ version: "Example Admin 7", explanationKey: "Deployment note" });
  render(<About t={key => `label:${key}`} tCap={({ key }) => `note:${key}`} />);
  expect(screen.getByText("Example Admin 7")).toBeTruthy();
  expect(screen.getByText("label:Version")).toBeTruthy();
  expect(screen.getByText("note:Deployment note")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("omits unset optional props and forwards the selected tab and credential hints", () => {
  const shell = vi.fn<(props: ComponentProps<Parameters<typeof createSettingsUiKitAdapters>[0]["SettingsDialogShell"]>) => null>(() => null);
  const execution = vi.fn<(props: ComponentProps<Parameters<typeof createSettingsUiKitAdapters>[0]["ExecutionTab"]>) => null>(() => null);
  const { SettingsDialogShell, ExecutionTab } = createSettingsUiKitAdapters({ SettingsDialogShell: shell, ExecutionTab: execution });
  const props: ComponentProps<typeof ExecutionTab> = {
    presets: [], config: {} as ComponentProps<typeof ExecutionTab>["config"], onConfigChange: vi.fn(),
    localCliUnavailableReason: undefined, port: { detectLocalAgents: vi.fn(), testConnection: vi.fn() },
    localCliScopeLabel: "scope", ariaLabel: "Agent", apiKeyStoredExternally: false,
    apiKeyPlaceholder: undefined, canDiscoverModels: false, describeProbeError: () => "Try again.",
    apiKeyFooter: null, formFooter: null, agentHandle: "execution",
  };
  const view = render(<><SettingsDialogShell tabs={[]} activeTabId={undefined} /><ExecutionTab {...props} /></>);
  expect(shell.mock.calls[0]?.[0]).not.toHaveProperty("activeTabId");
  expect(execution.mock.calls[0]?.[0]).not.toHaveProperty("localCliUnavailableReason");
  expect(execution.mock.calls[0]?.[0]).not.toHaveProperty("apiKeyPlaceholder");
  view.rerender(<><SettingsDialogShell tabs={[]} activeTabId="language" />
    <ExecutionTab {...props} localCliUnavailableReason="Offline" apiKeyPlaceholder="Stored key" /></>);
  expect(shell.mock.lastCall?.[0]).toMatchObject({ activeTabId: "language", tabs: [] });
  expect(execution.mock.lastCall?.[0]).toMatchObject({ localCliUnavailableReason: "Offline", apiKeyPlaceholder: "Stored key", agentHandle: "execution" });
});
