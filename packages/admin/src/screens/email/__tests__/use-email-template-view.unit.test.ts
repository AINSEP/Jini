// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useEmailTemplateView } from "../hooks/use-email-template-view.hooks.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("starts on Preview and retains the operator's tab and device selections", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 640px)" }));
  const defaults = renderHook(() => useEmailTemplateView());
  expect(defaults.result.current.tab).toBe("preview");
  expect(defaults.result.current.device).toBe("mobile");
  const explicit = renderHook(() => useEmailTemplateView({}));
  expect(explicit.result.current.tab).toBe("preview");
  act(() => {
    explicit.result.current.setTab("html");
    explicit.result.current.setDevice("tablet");
  });
  explicit.rerender();
  expect(explicit.result.current.tab).toBe("html");
  expect(explicit.result.current.device).toBe("tablet");
  expect(defaults.result.current.device).toBe("mobile");
  act(() => explicit.result.current.setTab("preview"));
  expect(explicit.result.current.tab).toBe("preview");
});

it("measures the attached pane, updates on resize and disconnects on detach", () => {
  const registrations = new Map<Element, (entries: { target: Element; contentRect: { width: number } }[]) => void>();
  class Observer {
    private target: Element | null = null;
    constructor(private readonly onResize: (entries: { target: Element; contentRect: { width: number } }[]) => void) {}
    observe(target: Element) { this.target = target; registrations.set(target, this.onResize); }
    disconnect() { if (this.target) registrations.delete(this.target); }
  }
  vi.stubGlobal("ResizeObserver", Observer);
  const { result } = renderHook(() => useEmailTemplateView());
  expect(result.current.paneWidth).toBe(880);
  const frame = document.createElement("div");
  act(() => result.current.frameRef(frame));
  const resize = registrations.get(frame);
  if (!resize) throw new Error("The preview frame was not observed");
  act(() => resize([{ target: frame, contentRect: { width: 714 } }]));
  expect(result.current.paneWidth).toBe(714);
  act(() => resize([{ target: frame, contentRect: { width: 502 } }]));
  expect(result.current.paneWidth).toBe(502);
  act(() => result.current.frameRef(null));
  expect(registrations.size).toBe(0);
});
