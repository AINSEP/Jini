// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { EmailApi, EmailTemplateDetail } from "../email-api.types.js";
import { useEmailTemplateEditor } from "../hooks/use-email-template-editor.hooks.js";

class FakeApiError extends Error { readonly status = 500; }

it("BUG J-B15: clears the prior template's preview and fields on loading another template", async () => {
  const old: EmailTemplateDetail = { id: "a", name: "Old", subject: "Old", fields: [], html: "<p>{{oldOnly}}</p>", undeclaredFields: ["oldOnly"], version: 1, updatedAt: "now" };
  const next: EmailTemplateDetail = { ...old, id: "b", name: "New", html: "<p>{{newOnly}}</p>", fields: [{ name: "newName" }], undeclaredFields: ["newOnly"] };
  const previewTemplate = vi.fn<EmailApi["previewTemplate"]>(async ({ html, mode }) => {
    if (html !== old.html || mode !== "admin") throw new Error("unexpected preview request");
    return { html: "<p>Old preview</p>", subject: "Old", undeclaredFields: ["oldOnly"], missingFields: [], mode, scriptsStripped: false };
  });
  const unexpected = async () => { throw new Error("unexpected template write"); };
  const api = {
    getTemplate: async ({ id }: { id: string }) => id === "a" ? old : id === "b" ? next : unexpected(),
    saveTemplateHtml: unexpected, renameTemplate: unexpected, previewTemplate,
  };
  vi.useFakeTimers();
  try {
    const { result, rerender, unmount } = renderHook(({ id }) => useEmailTemplateEditor({ id, api, ApiError: FakeApiError }, { debounceMs: 10 }), { initialProps: { id: "a" } });
    try {
      await act(async () => {});
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      expect({ preview: result.current.preview.data?.html, fields: result.current.fieldNames }).toEqual({ preview: "<p>Old preview</p>", fields: ["oldOnly"] });
      await act(async () => { rerender({ id: "b" }); });
      expect(result.current.html).toBe("<p>{{newOnly}}</p>");
      expect({ preview: result.current.preview.data, fields: result.current.fieldNames }).toEqual({ preview: null, fields: ["newName", "newOnly"] });
    } finally { unmount(); }
  } finally { vi.useRealTimers(); }
});
