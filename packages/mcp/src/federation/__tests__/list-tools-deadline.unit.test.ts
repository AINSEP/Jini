import { afterEach, describe, expect, it, vi } from "vitest";
import { listToolsWithin } from "../list-tools-deadline.js";
import { drainToolsList, McpProtocolError } from "../mcp-protocol.js";
import type { McpSessionPort, RemoteToolDescriptor } from "../ports.js";
import { federateSession } from "../registrations.js";

afterEach(() => { vi.useRealTimers(); });

const nextTurn = () => new Promise<void>((resolve) => { setImmediate(resolve); });

/** A session over the real drain whose remote hands out a fresh cursor on every page, forever. */
function endlessSession() {
  let pages = 0;
  let closed = false;
  const session = {
    listTools: () => drainToolsList({ requestPage: async () => {
      await nextTurn();
      if (closed) throw new McpProtocolError({ message: "mcp-federation: session is closed" });
      pages += 1;
      return { tools: [{ name: `t${pages}`, inputSchema: { type: "object" } }], nextCursor: `fresh-${pages}` };
    } }),
    callTool: async () => { throw new Error("never called"); },
    close: async () => { closed = true; },
  } as unknown as McpSessionPort;
  return { session, pages: () => pages };
}

describe("listToolsWithin", () => {
  it("aborts the outstanding list request at the deadline", async () => {
    vi.useFakeTimers();
    const abort = vi.fn();
    const session = { listTools: ({ signal }: { signal?: AbortSignal } = {}) => {
      signal?.addEventListener("abort", abort, { once: true });
      return new Promise<never>(() => undefined);
    } } as unknown as McpSessionPort;
    const result = expect(listToolsWithin({ session, timeoutMs: 25 })).rejects.toMatchObject({ code: "MCP_TOOLS_LIST_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(25);
    await result;
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("ends a remote that hands out fresh cursors forever, which the repeated-cursor check cannot see", async () => {
    const { session, pages } = endlessSession();
    const error = await listToolsWithin({ session, timeoutMs: 40 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(McpProtocolError);
    expect((error as McpProtocolError).code).toBe("MCP_TOOLS_LIST_TIMEOUT");
    expect((error as Error).message).toContain("did not finish within 40ms");
    expect(pages()).toBeGreaterThan(1);

    // Closing the session, as every caller does on failure, stops the drain that is still running.
    await session.close({});
    await nextTurn();
    const stoppedAt = pages();
    await nextTurn();
    await nextTurn();
    expect(pages()).toBe(stoppedAt);
  });

  it("returns every tool of a finite catalog and leaves no timer behind", async () => {
    vi.useFakeTimers();
    const tools: RemoteToolDescriptor[] = Array.from({ length: 262 }, (_unused, index) => ({ name: `tool_${index}`, inputSchema: { type: "object" } }));
    const session = { listTools: async () => tools } as unknown as McpSessionPort;
    await expect(listToolsWithin({ session, timeoutMs: 1_000 })).resolves.toHaveLength(262);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes through the session's own failure", async () => {
    const session = { listTools: async () => { throw new McpProtocolError({ message: "mcp-federation: boom" }); } } as unknown as McpSessionPort;
    await expect(listToolsWithin({ session, timeoutMs: 1_000 })).rejects.toThrow("mcp-federation: boom");
  });
});

describe("federateSession", () => {
  it("bounds the tools/list drain by the connection's connectTimeoutMs", async () => {
    vi.useFakeTimers();
    const session = { listTools: () => new Promise<never>(() => undefined) } as unknown as McpSessionPort;
    const pending = federateSession({ session, config: { connectTimeoutMs: 5_000 } as never, deps: {} as never, nativeToolIds: new Set() });
    let done = false;
    const settled = pending.catch((caught: unknown) => caught).finally(() => { done = true; });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toMatchObject({ code: "MCP_TOOLS_LIST_TIMEOUT" });
  });
});
