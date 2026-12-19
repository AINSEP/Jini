import { describe, expect, test, vi } from "vitest";
import { FEDERATED_CONNECTION_DEFAULTS } from "../../config.js";
import { McpAuthFailedError, McpProtocolError } from "../../mcp-protocol.js";
import { externalMcpAdmissionRevision } from "../access.js";
import { probeExternalMcpServer, type ExternalMcpProbePorts, type ExternalMcpStdioVerification } from "../probe.js";

const WS = "acme-ws-1";
const record = (over: Record<string, unknown> = {}) => ({ serverId: "remote", workspaceId: WS, label: "Remote", transport: "streamable_http", enabled: true, authMode: "none", oauthStatus: null, ...over });
const config = { serverId: "remote", label: "Remote", transport: "streamable_http", authMode: "none", enabled: true, allowedToolNames: ["read_thing"], writeAllowedToolNames: [],
  target: { kind: "streamable_http", url: "https://mcp.acme.test/mcp", headers: {} }, admissionRevision: "r1" };
function ports(over: Partial<ExternalMcpProbePorts> & { row?: Record<string, unknown> | null; failures?: unknown[]; configs?: unknown[] } = {}): ExternalMcpProbePorts {
  const row = over.row === undefined ? record() : over.row;
  return {
    repo: { findByServerId: async () => row as never },
    readEnabledConfigs: async () => ({ configs: (over.configs ?? [config]) as never, failures: (over.failures ?? []) as never }),
    connect: over.connect ?? (async () => ({ listTools: async () => [], callTool: async () => { throw new Error("never"); }, close: async () => undefined }) as never),
  };
}
const probe = (p: ExternalMcpProbePorts) => probeExternalMcpServer({ ports: p, workspaceId: WS, serverId: "remote" });

describe("probeExternalMcpServer", () => {
  test("record-level refusals never resolve credentials or connect", async () => {
    let reads = 0; let connects = 0;
    const counting = (p: ExternalMcpProbePorts): ExternalMcpProbePorts => ({ ...p, readEnabledConfigs: async (r) => { reads += 1; return p.readEnabledConfigs(r); }, connect: async (r) => { connects += 1; return p.connect(r); } });
    expect(await probe(counting(ports({ row: null })))).toEqual({ ok: false, failure: { kind: "unknown_server" } });
    expect(await probe(counting(ports({ row: record({ transport: "stdio" }) })))).toEqual({ ok: false, failure: { kind: "local_command", stage: "record" } });
    expect(await probe(counting(ports({ row: record({ enabled: false }) })))).toEqual({ ok: false, failure: { kind: "disabled" } });
    expect(await probe(counting(ports({ row: record({ authMode: "oauth", oauthStatus: "needs_reauth" }) })))).toEqual({ ok: false, failure: { kind: "reauth_required", stage: "stored", label: "Remote" } });
    expect([reads, connects]).toEqual([0, 0]);
  });

  test("a store miss maps by the typed category, never by reason wording", async () => {
    expect(await probe(ports({ configs: [], failures: [{ serverId: "remote", reason: "reworded entirely", category: "reauth_required" }] })))
      .toEqual({ ok: false, failure: { kind: "reauth_required", stage: "resolve", reason: "reworded entirely" } });
    expect(await probe(ports({ configs: [], failures: [{ serverId: "remote", reason: "its authorization expired or was revoked — reconnect it in Console" }] })))
      .toEqual({ ok: false, failure: { kind: "unresolved", reason: "its authorization expired or was revoked — reconnect it in Console" } });
    expect(await probe(ports({ configs: [], failures: [] }))).toEqual({ ok: false, failure: { kind: "unresolved" } });
  });

  test("connects with the connect timeout, lists once and always closes", async () => {
    const seen: unknown[] = []; let closed = 0;
    const result = await probe(ports({ connect: async ({ spec, requestTimeoutMs }) => {
      seen.push(spec.url, requestTimeoutMs);
      return { listTools: async () => [{ name: "read_thing", description: "Reads.", inputSchema: { type: "object" } }], callTool: async () => { throw new Error("never"); }, close: async () => { closed += 1; } } as never;
    } }));
    expect(result.ok).toBe(true);
    expect(seen[0]).toBe("https://mcp.acme.test/mcp");
    expect(typeof seen[1]).toBe("number");
    expect(closed).toBe(1);
  });

  test("a remote whose tools/list never finishes is reported as a timeout and closed", async () => {
    vi.useFakeTimers();
    try {
      let closed = 0;
      const pending = probe(ports({ connect: async () => ({ listTools: () => new Promise<never>(() => undefined), callTool: async () => { throw new Error("never"); }, close: async () => { closed += 1; } }) as never }));
      await vi.advanceTimersByTimeAsync(FEDERATED_CONNECTION_DEFAULTS.connectTimeoutMs);
      expect(await pending).toEqual({ ok: false, failure: { kind: "timeout" } });
      expect(closed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("connection failures collapse to closed categories", async () => {
    const failing = (error: unknown) => ports({ connect: async () => { throw error; } });
    expect(await probe(failing(new McpAuthFailedError({ message: "x" } as never)))).toEqual({ ok: false, failure: { kind: "auth" } });
    expect(await probe(failing(Object.assign(new Error("upstream said sk_secret"), { status: 403 })))).toEqual({ ok: false, failure: { kind: "auth" } });
    expect(await probe(failing(Object.assign(new Error("slow"), { name: "TimeoutError" })))).toEqual({ ok: false, failure: { kind: "timeout" } });
    expect(await probe(failing(new McpProtocolError({ message: "request timed out" } as never)))).toEqual({ ok: false, failure: { kind: "timeout" } });
    expect(await probe(failing(new Error("ECONNREFUSED")))).toEqual({ ok: false, failure: { kind: "unreachable" } });
  });
});

test.each([
  [{ statusCode: 401 }, 'auth'],
  [{ statusCode: 503 }, 'unreachable'],
  ['timeout', 'unreachable'],
] as const)('maps a legacy statusCode or non-Error rejection without leaking the rejection: %j', async (error, kind) => {
  const p = ports({ connect: async () => { throw error; } });
  expect(await probe(p)).toStrictEqual({ ok: false, failure: { kind } });
});

test("a listing failure after connecting still closes the session, and a failing close never changes the category", async () => {
  let closes = 0;
  const p = ports({ connect: async () => ({
    listTools: async () => { throw Object.assign(new Error("upstream token sk_secret"), { status: 401 }); },
    callTool: async () => { throw new Error("never"); },
    close: async () => { closes += 1; throw new Error("close failed"); },
  }) as never });
  expect(await probe(p)).toStrictEqual({ ok: false, failure: { kind: "auth" } });
  expect(closes).toBe(1);
});

const savedCommand = {
  ...record({ transport: "stdio", enabled: false }),
  createdAt: "2026-01-02T03:04:05.000Z", command: "docs-mcp", args: '["--local"]', url: null,
  authMode: "none", sealedEnv: null, sealedOAuth: null, version: 1,
} as const;
const revision = externalMcpAdmissionRevision(savedCommand);
const launch = { command: "docs-mcp", args: ["--local"], env: {} };
function stdioFixture() {
  const session = {
    listTools: vi.fn().mockResolvedValue([{ name: "read_thing", inputSchema: { type: "object" } }]),
    callTool: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const stdio = {
    approve: vi.fn().mockResolvedValue(true),
    resolve: vi.fn().mockResolvedValue({ ok: true, config: {
      ...config, transport: "stdio", admissionRevision: revision, target: { kind: "stdio", ...launch },
    } }),
    connect: vi.fn().mockResolvedValue(session),
    remember: vi.fn<ExternalMcpStdioVerification["remember"]>(),
  };
  const connect = vi.fn<ExternalMcpProbePorts["connect"]>();
  const p = { ...ports({ row: savedCommand, connect }), stdio };
  return { p, stdio, session, connect };
}

test("an approved saved disabled command is listed once and published for its exact access revision", async () => {
  const { p, stdio, session, connect } = stdioFixture();
  expect(await probe(p)).toMatchObject({ ok: true, tools: [{ remoteName: "read_thing" }] });
  expect(stdio.connect).toHaveBeenCalledExactlyOnceWith({
    spec: launch, requestTimeoutMs: FEDERATED_CONNECTION_DEFAULTS.connectTimeoutMs, signal: expect.any(AbortSignal),
  });
  expect(stdio.remember).toHaveBeenCalledExactlyOnceWith({ workspaceId: WS, serverId: "remote", admissionRevision: revision, names: ["read_thing"] });
  expect(connect).not.toHaveBeenCalled();
  expect(session.listTools).toHaveBeenCalledTimes(1);
  expect(session.callTool).not.toHaveBeenCalled();
  expect(session.close).toHaveBeenCalledTimes(1);
});

test("denied local verification never resolves credentials or launches a process", async () => {
  const { p, stdio } = stdioFixture();
  stdio.approve.mockResolvedValue(false);
  expect(await probe(p)).toEqual({ ok: false, failure: { kind: "local_command", stage: "record" } });
  expect(stdio.resolve).not.toHaveBeenCalled();
  expect(stdio.connect).not.toHaveBeenCalled();
  expect(stdio.remember).not.toHaveBeenCalled();
});

test("a saved command changed during verification cannot publish a listing", async () => {
  const { p, stdio, session } = stdioFixture();
  const read = vi.fn(p.repo.findByServerId).mockResolvedValueOnce(savedCommand as never)
    .mockResolvedValueOnce({ ...savedCommand, version: 2, args: '["changed"]' } as never);
  expect(await probe({ ...p, repo: { findByServerId: read } })).toEqual({ ok: false, failure: { kind: "unresolved" } });
  expect(stdio.remember).not.toHaveBeenCalled();
  expect(session.close).toHaveBeenCalledTimes(1);
});

test("verification times out across handshake and listing and closes a stalled child", async () => {
  vi.useFakeTimers();
  try {
    const { p, stdio, session } = stdioFixture();
    const timeoutMs = FEDERATED_CONNECTION_DEFAULTS.connectTimeoutMs;
    stdio.connect.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(session), timeoutMs - 1)));
    session.listTools.mockReturnValue(new Promise(() => undefined));
    const result = probe(p);
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(await result).toEqual({ ok: false, failure: { kind: "timeout" } });
    expect(session.listTools).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(stdio.remember).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
