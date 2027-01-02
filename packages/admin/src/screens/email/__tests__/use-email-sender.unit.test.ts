// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useEmailSender } from "../hooks/use-email-sender.hooks.js";

/** @file The sender form: typing during a save survives it, and the screen knows which half was stored. */

class FakeApiError extends Error { readonly status = 500; }

async function sender() {
  const stored: Record<string, unknown> = { senderName: "Acme", senderEmail: "old@example.com" };
  const gates: { key: string; settle: (error?: Error) => void }[] = [];
  const api = {
    readSender: vi.fn(async () => ({ data: Object.entries(stored).map(([key, value]) => ({ key, value })) })),
    saveSender: vi.fn(({ key, value }: { key: string; value: string }) => new Promise<void>((resolve, reject) => {
      gates.push({ key, settle: (error) => { if (error) { reject(error); return; } stored[key] = value; resolve(); } });
    })),
    readDns: vi.fn(async () => ({})), verifyDns: vi.fn(),
  };
  const onChanged = vi.fn();
  const hook = renderHook(() => useEmailSender({ api: api as never, ApiError: FakeApiError }, { onChanged }));
  await waitFor(() => expect(hook.result.current.draft.name).toBe("Acme"));
  return { ...hook, api, gates, stored, onChanged };
}

it("keeps a name typed during the save, still marked as changed", async () => {
  const { result, gates, stored } = await sender();
  act(() => result.current.setDraft({ name: " Acme Ltd ", email: "new@example.com" }));
  let saving!: Promise<void>;
  act(() => { saving = result.current.save(); });
  await act(async () => { gates[0]!.settle(); });
  act(() => result.current.setDraft({ name: "Acme Limited" }));
  await act(async () => { gates[1]!.settle(); await saving; });
  expect(stored).toEqual({ senderName: "Acme Ltd", senderEmail: "new@example.com" });
  expect(result.current.sender).toEqual({ kind: "loaded", data: { name: "Acme Ltd", email: "new@example.com" } });
  expect(result.current.draft).toEqual({ name: "Acme Limited", email: "new@example.com" });
  expect(result.current).toMatchObject({ dirty: true, saveState: "idle" });
});

it("shows the stored, trimmed values when nothing was typed meanwhile", async () => {
  const { result, gates } = await sender();
  act(() => result.current.setDraft({ name: " Acme Ltd " }));
  let saving!: Promise<void>;
  act(() => { saving = result.current.save(); });
  await act(async () => { gates[0]!.settle(); await saving; });
  expect(result.current).toMatchObject({ draft: { name: "Acme Ltd", email: "old@example.com" }, dirty: false, saveState: "saved" });
});

it("records the stored name when the address then fails, and retries only the address", async () => {
  const { result, api, gates, onChanged } = await sender();
  act(() => result.current.setDraft({ name: "Acme Ltd", email: "new@example.com" }));
  let saving!: Promise<void>;
  act(() => { saving = result.current.save(); });
  await act(async () => { gates[0]!.settle(); });
  await act(async () => { gates[1]!.settle(new FakeApiError("Address refused")); await saving; });
  expect(result.current.sender).toEqual({ kind: "loaded", data: { name: "Acme Ltd", email: "old@example.com" } });
  expect(result.current).toMatchObject({ draft: { name: "Acme Ltd", email: "new@example.com" }, dirty: true, saveState: { error: "Address refused" } });
  expect(onChanged).toHaveBeenCalledTimes(1);
  act(() => { void result.current.save(); });
  expect(api.saveSender.mock.calls.map(([call]) => call.key)).toEqual(["senderName", "senderEmail", "senderEmail"]);
});

it("does not start a second save while one is running, even after more typing", async () => {
  const { result, api } = await sender();
  act(() => result.current.setDraft({ name: "Acme Ltd" }));
  act(() => { void result.current.save(); });
  act(() => result.current.setDraft({ name: "Acme Limited" }));
  expect(result.current.saveState).toBe("saving");
  act(() => { void result.current.save(); });
  expect(api.saveSender).toHaveBeenCalledTimes(1);
});
