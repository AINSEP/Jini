// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { errorMessage, useLoad } from "../hooks/email-load.hooks.js";

/** Stand-in for the host's transport error class (message + HTTP status), injected as `ApiError`. */
class ApiError extends Error {
  readonly status: number;
  readonly body?: unknown;
  constructor({ message, status, body }: { message: string; status: number; body?: unknown }) { super(message); this.status = status; this.body = body; }
}

/** @file Tab reads distinguish permission, transport failure and empty data, and discard stale reads. */
describe("useLoad", () => {
  it("starts loading, then keeps a successfully loaded empty list", async () => {
    const load = vi.fn(async () => ({ items: [] }));
    const { result } = renderHook(() => useLoad({ ApiError, load }));
    expect(result.current.view).toEqual({ kind: "loading" });
    await waitFor(() => expect(result.current.view).toEqual({ kind: "loaded", data: { items: [] } }));
  });

  it("shows forbidden for 403 instead of an empty list", async () => {
    const load = vi.fn(async () => { throw new ApiError({ message: "Forbidden", status: 403 }); });
    const { result } = renderHook(() => useLoad({ ApiError, load }));
    await waitFor(() => expect(result.current.view).toEqual({ kind: "forbidden" }));
  });

  it.each([
    { error: { code: "INTERNAL_ERROR", requestId: "ERR-0000-0000-0000-0052" } },
    { error: "Unavailable", code: "INTERNAL_ERROR", errorId: "ERR-0000-0000-0000-0052" },
    { error: { code: "INTERNAL_ERROR", message: "Unavailable", details: { errorId: "ERR-0000-0000-0000-0052" } } },
  ])("shows safe email copy and the upstream incident reference before retrying for %j", async body => {
    const load = vi.fn<() => Promise<string[]>>().mockRejectedValueOnce(new ApiError({ message: "private email canary", status: 503, body })).mockResolvedValueOnce(["fresh"]);
    const { result } = renderHook(() => useLoad({ ApiError, load }));
    await waitFor(() => expect(result.current.view).toEqual({ kind: "error", message: "Email settings could not load. Try loading them again. (error ERR-0000-0000-0000-0052)" }));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.view).toEqual({ kind: "loaded", data: ["fresh"] }));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("uses email-specific copy for an unexpected local exception", async () => {
    const load = vi.fn(async () => { throw new Error("private disk path and token"); });
    const { result } = renderHook(() => useLoad({ ApiError, load }));
    await waitFor(() => expect(result.current.view).toEqual({ kind: "error", message: "Email settings could not load. Try loading them again." }));
  });

  it("a superseded read cannot replace the new result", async () => {
    let resolveOld!: (data: string) => void;
    const oldLoad = vi.fn(() => new Promise<string>((resolve) => { resolveOld = resolve; }));
    const newLoad = vi.fn(async () => "new result");
    const { result, rerender } = renderHook(({ load }) => useLoad({ ApiError, load }), { initialProps: { load: oldLoad } });
    rerender({ load: newLoad });
    await waitFor(() => expect(result.current.view).toEqual({ kind: "loaded", data: "new result" }));
    await act(async () => resolveOld("old result"));
    expect(result.current.view).toEqual({ kind: "loaded", data: "new result" });
  });

});

it("uses the safe fallback for an API error with no caller-safe message", () => {
  const error = new ApiError({ status: 503, message: "" });
  expect(errorMessage({ error, ApiError }, { fallback: "Delivery status unavailable." })).toBe("Delivery status unavailable.");
});
