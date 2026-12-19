import { describe, expect, it } from "vitest";
import { createStrictGuard } from "@jini-ai/platform/http/guarded";
import type { PinnedPeer, StrictSend, WireMessage, WireReply } from "@jini-ai/core/contracts/runtime";
import {
  CredentialedRequestTransportError, CredentialedRequestValidationError, CredentialNotFoundError,
  InMemoryCredentialedRequestAuditLog, sendCredentialedOnce, type StrictCredentialDeps,
} from "../index.js";
import { MemoryCredentialResolver } from "./resolver-fixtures.js";

const input = { workspaceId: "workspace", label: "credential", method: "POST", url: "https://example.test/upload?b=2&a=1#unused" };
const secret = "test-secret-that-must-stay-private";
const signature = `test-valid-signature:${secret}:suffix`;
const token = new AbortController().signal;

function fixture(send?: (request: StrictSend) => Promise<WireReply>) {
  const resolver = new MemoryCredentialResolver();
  const credential = { baseUrl: "https://example.test", additionalHosts: [], connection: { token: secret } };
  const key = JSON.stringify([input.workspaceId, input.label]);
  resolver.rows.set(key, credential);
  const audit = new InMemoryCredentialedRequestAuditLog();
  const lookups: string[] = [];
  const sends: { request: StrictSend; peer: PinnedPeer }[] = [];
  const clock = { nowMs: () => 0, timeoutSignal: ({ timeoutMs }: { timeoutMs: number }) => AbortSignal.timeout(timeoutMs) };
  const deps: StrictCredentialDeps = {
    audit, resolver, clock, timeoutMs: 3_000,
    limits: { upload: 8, encoded: 1024, decoded: 1024 },
    schemeRegistry: { async load() { return []; } },
    guard: createStrictGuard({
      clock, userAgent: "Integration fixture", maxUploadBytes: 8, authHeaderNames: ["Authorization", "X-Signature"],
      policy: {
        allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 5,
        connectTimeoutMs: 3_000, maxResponseBytes: 1024, maxDecompressedBytes: 1024,
      },
      dns: { async resolve({ hostname }) { lookups.push(hostname); return ["93.184.216.34"]; } },
      transport: { async sendOnce(request, peer) {
        sends.push({ request, peer });
        return send ? send(request) : { status: 200, bytes: Buffer.from("complete") };
      } },
    }),
  };
  return { deps, sends, lookups, audit, resolver, credential, key };
}

describe("strict credentialed HTTP", () => {
  it("signs and sends unnormalized UTF-8 at the exact cap and redacts reflected custom auth", async () => {
    const body = "e\u0301é";
    const bytes = Buffer.from(body);
    const { deps, sends, lookups, audit, resolver, credential } = fixture(async ({ headers }) => ({
      status: 201, bytes: Buffer.from(`echo ${headers["x-signature"]} / ${secret}`),
    }));
    deps.limits = { ...deps.limits, upload: bytes.length };
    const signed: WireMessage[] = [];
    deps.sign = async (resolved, message) => {
      expect(resolved).toEqual(credential);
      expect(lookups).toEqual(["example.test"]);
      signed.push(message);
      return { "X-Signature": `  ${signature}  ` };
    };
    const result = await sendCredentialedOnce(deps, input, { body, headers: { "X-Upload": "  tag  " }, signal: token });
    expect(result).toEqual({ executed: true, status: 201, headers: {}, bodyText: "echo [REDACTED] / [REDACTED]" });
    const headers = {
      "user-agent": "Integration fixture", "x-upload": "tag", host: "example.test", "content-length": String(bytes.length),
    };
    const message = {
      method: "POST", url: "https://example.test/upload?b=2&a=1",
      bytes: new Uint8Array(bytes), headers,
    };
    expect(signed).toEqual([message]);
    expect(sends).toEqual([{
      request: { ...message, headers: { ...headers, "x-signature": signature }, limits: deps.limits, redirect: "error",
        signal: expect.any(AbortSignal), timeoutMs: expect.any(Number) },
      peer: { ip: "93.184.216.34", port: 443, authority: "example.test", tlsServerName: "example.test" },
    }]);
    expect(lookups).toEqual(["example.test"]);
    expect(resolver.describeCalls).toBe(1);
    expect(resolver.resolveCalls).toBe(1);
    expect(audit.entries).toEqual([{ label: "credential", host: "example.test", method: "POST", status: 201, bodyBytes: bytes.length, at: "1970-01-01T00:00:00.000Z" }]);
  });

  it("consumes a reused chunk only once and signs its original bytes with the default scheme", async () => {
    const { deps, sends, resolver } = fixture();
    const chunk = Uint8Array.of(0, 255);
    let pulls = 0;
    const body = (async function* () {
      expect(resolver.resolveCalls).toBe(0);
      pulls++;
      yield chunk;
      chunk.set([42, 0]);
      pulls++;
      yield chunk;
      chunk.fill(10);
      pulls++;
    })();
    await sendCredentialedOnce(deps, input, { body, signal: token });
    expect(pulls).toBe(3);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.request.bytes).toEqual(Uint8Array.of(0, 255, 42, 0));
    expect(sends[0]!.request.headers.authorization).toBe(`Bearer ${secret}`);
    expect(sends[0]!.request.headers["content-length"]).toBe("4");
  });

  it("closes an over-cap iterator before credential resolution, DNS or a send", async () => {
    const { deps, sends, lookups, resolver, audit } = fixture();
    let pulls = 0;
    let closes = 0;
    const body: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]() {
      return {
        async next() { pulls++; return { done: false, value: new Uint8Array(5) }; },
        async return() { closes++; return { done: true, value: undefined }; },
      };
    } };
    await expect(sendCredentialedOnce(deps, input, { body, signal: token })).rejects.toThrow(CredentialedRequestValidationError);
    expect([pulls, closes, resolver.describeCalls, resolver.resolveCalls]).toEqual([2, 1, 1, 0]);
    expect(sends).toEqual([]);
    expect(lookups).toEqual([]);
    expect(audit.entries.map(({ status }) => status)).toEqual([0]);
  });

  it.each(["abort", "deadline"])("closes a stalled iterator on %s", async (cause) => {
    const { deps, sends, resolver } = fixture();
    const caller = new AbortController();
    if (cause === "deadline") deps.timeoutMs = 50;
    let started!: () => void;
    const pulling = new Promise<void>((resolve) => { started = resolve; });
    let closes = 0;
    const body: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]() {
      return {
        next() { started(); return new Promise(() => {}); },
        async return() { closes++; return { done: true, value: undefined }; },
      };
    } };
    const result = sendCredentialedOnce(deps, input, { body, signal: caller.signal });
    const rejected = expect(result).rejects.toThrow("Strict credentialed HTTP request failed.");
    await pulling;
    if (cause === "abort") caller.abort(secret);
    await rejected;
    expect([closes, resolver.resolveCalls, sends.length]).toEqual([1, 0, 0]);
  });

  it.each([
    { request: { ...input, method: "GET" }, headers: {} },
    { request: { ...input, method: "HEAD" }, headers: {} },
    { request: { ...input, url: "http://example.test/" }, headers: {} },
    { request: { ...input, url: "https://off-origin.test/" }, headers: {} },
    { request: input, headers: { "Content-Length": "1" } },
    { request: input, headers: { AUTHORIZATION: secret } },
  ])("validates method, origin and headers before opening the upload iterator (%j)", async ({ request, headers }) => {
    const { deps, sends, resolver } = fixture();
    let opened = 0;
    const body = { async *[Symbol.asyncIterator]() { opened++; yield Uint8Array.of(1); } };
    await expect(sendCredentialedOnce(deps, request, { body, headers, signal: token })).rejects.toThrow(CredentialedRequestValidationError);
    expect([opened, resolver.resolveCalls, sends.length]).toEqual([0, 0, 0]);
  });

  it("rechecks the decrypted origin after upload preparation without exposing changed origins", async () => {
    const { deps, sends, resolver, credential, key } = fixture();
    const body = (async function* () {
      resolver.rows.set(key, { ...credential, baseUrl: "https://different.test/" });
      yield Uint8Array.of(2);
    })();
    await expect(sendCredentialedOnce(deps, input, { body, signal: token }))
      .rejects.toThrow("Target origin is outside the saved credential scope.");
    expect(resolver.resolveCalls).toBe(1);
    expect(sends).toEqual([]);
  });

  it("reports an absent credential before reading an upload", async () => {
    const { deps, sends, resolver, key } = fixture();
    resolver.rows.delete(key);
    const body = { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { throw new Error("unexpected iteration"); } };
    await expect(sendCredentialedOnce(deps, input, { body, signal: token })).rejects.toThrow(CredentialNotFoundError);
    expect([resolver.resolveCalls, sends.length]).toEqual([0, 0]);
  });

  it("refuses a guard that never asks to authorize", async () => {
    const { deps, resolver } = fixture();
    deps.guard = { async send() { return { status: 200, bytes: Buffer.from("incomplete adapter") }; } };
    await expect(sendCredentialedOnce(deps, input, { signal: token })).rejects.toThrow(CredentialedRequestTransportError);
    expect(resolver.resolveCalls).toBe(0);
  });

  it("discards secret-bearing guard errors and audits one uncertain send", async () => {
    const { deps, sends, audit } = fixture(async () => { throw new Error(`connection lost after ${secret}`); });
    await expect(sendCredentialedOnce(deps, input, { body: Uint8Array.of(0), signal: token }))
      .rejects.toThrow(/^Strict credentialed HTTP request failed\.$/);
    expect(sends).toHaveLength(1);
    expect(audit.entries.map(({ status, bodyBytes }) => [status, bodyBytes])).toEqual([[0, 1]]);
    expect(JSON.stringify(audit.entries)).not.toContain(secret);
  });

  it("returns a complete 401 without another authorization or send", async () => {
    const { deps, sends, resolver } = fixture(async () => ({
      status: 401, bytes: Buffer.from(`unauthorized: ${secret}`),
    }));
    const result = await sendCredentialedOnce(deps, input, { signal: token });
    expect(result).toMatchObject({ executed: true, status: 401, bodyText: "unauthorized: [REDACTED]" });
    expect(result.authDiagnostic?.schemeSent).toBe("Bearer");
    expect([sends.length, resolver.resolveCalls]).toEqual([1, 1]);
  });
});
