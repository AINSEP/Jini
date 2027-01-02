import { expect, it, vi } from "vitest";
import { useState } from "react";
import { FetchQueryProvider } from "@jini-ai/ui/fetch-query";
import { act, renderHook, waitFor } from "./harness.js";
import { createFakeFormsPort, useFormEditor } from "./legacy-ports.js";

/** @file Typing while a form is being saved is never replaced by the save's response. */

const t = (key: string) => key;
const wrapper = ({ children }: { children: React.ReactNode }) => <FetchQueryProvider>{children}</FetchQueryProvider>;
const email = { id: "email", label: "Email", type: "email" as const, required: true };
const form = {
  id: "f1", workspaceId: "ws", name: "Contact", slug: "contact", fields: [email], notify: { enabled: false, recipients: [] }, version: 1,
  status: "active" as const, createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
};

/** Delays one port method until the returned `release` runs. */
function hold<K extends "updateForm" | "createForm">(port: ReturnType<typeof createFakeFormsPort>, method: K) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const run = port[method] as (...input: unknown[]) => Promise<unknown>;
  const spy = vi.fn(async (...input: unknown[]) => { await gate; return run(...input); });
  Object.assign(port, { [method]: spy });
  return { spy, release };
}

it("keeps newer edits after an update, still marked as unsaved", async () => {
  const port = createFakeFormsPort({ forms: [form] });
  const { release } = hold(port, "updateForm");
  const navigate = vi.fn();
  const { result } = renderHook(() => useFormEditor({ formId: "f1", tab: "fields" }, { port, navigate, t }), { wrapper });
  await waitFor(() => expect(result.current.form).not.toBeNull());
  act(() => result.current.setName("Contact us"));
  let saving!: void | Promise<void>;
  act(() => { saving = result.current.handleSave(); });
  act(() => { result.current.setName("Contact us today"); result.current.setFields([email, { ...email, id: "second" }]); });
  await act(async () => { release(); await saving; });
  expect(result.current.form?.name).toBe("Contact us");
  expect(result.current.name).toBe("Contact us today");
  expect(result.current.fields.map(field => field.id)).toEqual(["email", "second"]);
  act(() => result.current.leave.onBack({ preventDefault: () => {} }));
  expect(result.current.leave.confirmOpen).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
});

it("carries edits made during a create into the new form's editor", async () => {
  const port = createFakeFormsPort();
  const { release } = hold(port, "createForm");
  const { result } = renderHook(() => {
    const [formId, setFormId] = useState("new");
    return useFormEditor({ formId, tab: "fields" }, { port, navigate: (path: string) => setFormId(path.split("/").pop()!), t });
  }, { wrapper });
  act(() => { result.current.setName("Newsletter"); result.current.setSlug("newsletter"); });
  let saving!: void | Promise<void>;
  act(() => { saving = result.current.handleSave(); });
  act(() => result.current.setName("Newsletter signup"));
  await act(async () => { release(); await saving; });
  await waitFor(() => expect(result.current.form).not.toBeNull());
  expect(result.current.form?.name).toBe("Newsletter");
  expect(result.current.name).toBe("Newsletter signup");
});

it("takes the saved slug after a create, because the field can no longer be changed", async () => {
  const port = createFakeFormsPort();
  const { release } = hold(port, "createForm");
  const navigate = vi.fn();
  const { result } = renderHook(() => {
    const [formId, setFormId] = useState("new");
    return useFormEditor({ formId, tab: "fields" }, { port, navigate: (path: string) => { navigate(path); setFormId(path.split("/").pop()!); }, t });
  }, { wrapper });
  act(() => { result.current.setName("Newsletter"); result.current.setSlug("newsletter"); });
  let saving!: void | Promise<void>;
  act(() => { saving = result.current.handleSave(); });
  act(() => result.current.setSlug("newsletter-2"));
  await act(async () => { release(); await saving; });
  await waitFor(() => expect(result.current.form).not.toBeNull());
  expect(result.current.form?.slug).toBe("newsletter");
  expect(result.current.slug).toBe("newsletter");
  act(() => result.current.leave.onBack({ preventDefault: () => {} }));
  expect(result.current.leave.confirmOpen).toBe(false);
  expect(navigate).toHaveBeenLastCalledWith("/forms");
});
