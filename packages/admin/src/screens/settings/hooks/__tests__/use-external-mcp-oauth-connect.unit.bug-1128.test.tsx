// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useExternalMcpOAuthConnect, type ExternalMcpOAuthConnectPort, type ExternalMcpOAuthConnectWindow } from "../use-external-mcp-oauth-connect.hooks";

it("BUG J-B20: a cancelled OAuth start never navigates or listens for a callback", async () => {
  type Start = Awaited<ReturnType<ExternalMcpOAuthConnectPort["connectExternalMcpOAuth"]>>;
  let release!: (start: Start) => void;
  const response = new Promise<Start>(resolve => { release = resolve; });
  const popup = { location: { href: "about:blank" }, close: vi.fn() };
  const open = vi.fn(() => popup);
  const addEventListener = vi.fn();
  const win: ExternalMcpOAuthConnectWindow = { open, addEventListener, removeEventListener: vi.fn(), origin: "https://admin.example" };
  const port: ExternalMcpOAuthConnectPort = {
    connectExternalMcpOAuth: vi.fn(() => response),
    pollExternalMcpOAuthDevice: async () => { throw new Error("unexpected device poll"); },
  };
  const { result } = renderHook(() => useExternalMcpOAuthConnect({ serverId: "demo", grant: "authorization_code", onConnected: vi.fn(), port, callbackMessageType: "connected" }, { win: () => win }));
  let connecting!: Promise<void>;
  act(() => { connecting = result.current.connect(); });
  expect(port.connectExternalMcpOAuth).toHaveBeenCalledExactlyOnceWith({ serverId: "demo" });
  expect(result.current.state).toEqual({ phase: "starting" });
  act(() => result.current.cancel());
  await act(async () => {
    release({ auth: { kind: "redirect_required", authorizationUrl: "https://provider.example/auth", expiresAt: "now" } });
    await connecting;
  });
  expect({ state: result.current.state, opens: open.mock.calls, href: popup.location.href, closes: popup.close.mock.calls, listeners: addEventListener.mock.calls }).toEqual({
    state: { phase: "idle" }, opens: [[{ url: "about:blank" }]], href: "about:blank", closes: [[]], listeners: [],
  });
});
