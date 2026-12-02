import { expect, it, vi } from "vitest";
import { createDeployHostKit } from "../host-kit.js";

it("polling uses the host clock and sleep and closes its shared transport", async () => {
  vi.useFakeTimers();
  try {
    let time = 100;
    const close = vi.fn(async () => {});
    const sleep = vi.fn(async ({ ms }: { ms: number }) => { time += ms; });
    const fetchPort = vi.fn(async () => new Response(null, { status: 503 }));
    const kit = createDeployHostKit({ fetchFn: vi.fn(), now: () => time, sleep,
      createReachability: () => ({ guard: { assertSafeUrl: ({ raw }) => new URL(raw) }, fetch: fetchPort, close }),
      createSigV4Client: () => ({ fetch: vi.fn(), sign: vi.fn() }),
    });
    expect(await kit.waitForReachableDeploymentUrl(["docs.example.test"], { timeoutMs: 12, intervalMs: 5, providerLabel: "Docs" }))
      .toMatchObject({ status: "link-delayed", url: "https://docs.example.test" });
    expect(sleep.mock.calls).toEqual([[{ ms: 5 }], [{ ms: 5 }], [{ ms: 2 }]]);
    expect(time).toBe(112);
    expect(fetchPort.mock.calls.length).toBeGreaterThan(0);
    expect(close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("plugin naming and redirect adapters preserve normalization, length and caller input", () => {
  const kit = createDeployHostKit({ fetchFn: vi.fn(), now: () => 0, sleep: async () => {},
    createReachability: () => { throw new Error("pure adapters must not open a transport"); },
    createSigV4Client: () => ({ fetch: vi.fn(), sign: vi.fn() }),
  });
  expect(kit.normalizeDeploymentUrl(" docs.example.test/path ")).toBe("https://docs.example.test/path");
  expect(kit.safeDnsLabel(" A___B ")).toBe("a-b");
  expect(kit.safeDnsLabel("a".repeat(64))).toBe("a".repeat(63));
  expect(kit.safeProjectLabel("Hello World", 7)).toBe("hello-w");
  const init: RequestInit = { method: "POST", redirect: "follow", headers: { Authorization: "Bearer fixture" } };
  expect(kit.redirectGuardInit(init)).toEqual({ ...init, redirect: "manual" });
  expect(init.redirect).toBe("follow");
  expect(new kit.DeployError("refused")).toMatchObject({ message: "refused", status: 400 });
});

it("a timed-out transport still returns the caller's reason when both signals abort", async () => {
  const timeout = new AbortController();
  timeout.abort(new Error("deadline"));
  const caller = new AbortController();
  const reason = new Error("cancelled by owner");
  caller.abort(reason);
  const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  try {
    const kit = createDeployHostKit({ fetchFn: async () => { throw reason; }, now: () => 0, sleep: async () => {},
      createReachability: () => { throw new Error("not a probe"); },
      createSigV4Client: () => ({ fetch: vi.fn(), sign: vi.fn() }),
    });
    await expect(kit.fetch("https://docs.example.test", { signal: caller.signal }, { timeoutMs: 5 })).rejects.toBe(reason);
  } finally { timeoutSpy.mockRestore(); }
});

it("caller abort identity wins and reachability closes on refusal", async () => {
  const reason = new Error("caller cancelled");
  const caller = new AbortController(); caller.abort(reason);
  const fetchFn = vi.fn<typeof fetch>(async (_input, init) => { init?.signal?.throwIfAborted(); throw new Error("missing caller signal"); });
  const close = vi.fn(async () => {});
  const guardedFetch = vi.fn();
  const kit = createDeployHostKit({ fetchFn,
    createReachability: () => ({ guard: { assertSafeUrl: () => { throw new Error("refused"); } }, fetch: guardedFetch, close }),
    now: () => 0, sleep: async () => {}, createSigV4Client: () => ({ fetch: vi.fn(), sign: vi.fn() }),
  });
  const { fetch: kitFetch, probeContent } = kit;
  if (!kitFetch || !probeContent) throw new Error("deploy host kit exposes no fetch/probeContent");
  await expect(kitFetch("https://example.test", { signal: caller.signal }, { timeoutMs: 10000 })).rejects.toBe(reason);
  expect(await probeContent({ url: "https://refused.test", expected: "proof" })).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
  expect(guardedFetch).not.toHaveBeenCalled();
});

it("a content proof distinguishes the deployed bytes from stale, oversized and empty responses", async () => {
  const close = vi.fn(async () => {});
  const cancelled = vi.fn();
  const guard = vi.fn(({ raw }: { raw: string }) => new URL(raw));
  const proof = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode("x".repeat(4097))); },
    cancel: cancelled,
  });
  const responses = [new Response("deploy-v3"), new Response("deploy-v2"), new Response(proof), new Response(null), new Response("deploy-v3", { status: 503 })];
  const fetchPort = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error("unexpected probe");
    return next;
  });
  const kit = createDeployHostKit({
    fetchFn: async () => { throw new Error("proof must use the guarded transport"); },
    createReachability: () => ({ guard: { assertSafeUrl: guard }, fetch: fetchPort, close }),
    now: () => 400, sleep: async () => {}, createSigV4Client: () => ({ fetch: vi.fn(), sign: vi.fn() }),
  });
  const url = "https://docs.example.test/.well-known/deployment";
  if (!kit.probeContent) throw new Error("content probe is missing");
  for (const expectedResult of [true, false, false, false, false]) {
    expect(await kit.probeContent({ url, expected: "deploy-v3" })).toBe(expectedResult);
  }
  expect(guard.mock.calls).toEqual(Array.from({ length: 5 }, () => [{ raw: url, label: "deployment content proof" }]));
  expect(fetchPort.mock.calls).toEqual(Array.from({ length: 5 }, () => [{ url }, { init: { signal: expect.any(AbortSignal), redirect: "error" } }]));
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(5);
});

it("the plugin ABI preserves error details and passes the positional probe detector a response and body", async () => {
  const response = new Response("gated", { status: 401 });
  const close = vi.fn(async () => {});
  const kit = createDeployHostKit({
    fetchFn: vi.fn(), createReachability: () => ({ guard: { assertSafeUrl: ({ raw }) => new URL(raw) }, fetch: async () => response, close }),
    now: () => 400, sleep: async () => {}, createSigV4Client: () => ({ fetch: vi.fn(), sign: vi.fn() }),
  });
  const detector = vi.fn((resp: Response) => resp.status === 401);
  const result = await kit.checkDeploymentUrl("https://docs.example.test", { detectProtected: detector });
  expect(result).toMatchObject({ reachable: false, status: "protected", statusCode: 401 });
  expect(detector).toHaveBeenCalledExactlyOnceWith(response, "gated");
  expect(close).toHaveBeenCalledTimes(1);
  expect(new kit.DeployError("Provider refused", 422, { provider: "docs" })).toMatchObject({
    message: "Provider refused", status: 422, details: { provider: "docs" },
  });
  let refusal: unknown;
  try {
    kit.assertNotRedirected(new Response(null, { status: 302 }), "Docs");
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(kit.DeployError);
});

it("host fetch reports only its timeout with an origin-only error and maintains simple plugin-call adapters", async () => {
  const timeoutController = new AbortController();
  const deadline = new Error("deadline expired");
  timeoutController.abort(deadline);
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeoutController.signal);
  try {
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => { init?.signal?.throwIfAborted(); return new Response("unexpected"); });
    const sleep = vi.fn<Parameters<typeof createDeployHostKit>[0]["sleep"]>(async () => {});
    const signer = { fetch: vi.fn(), sign: vi.fn() };
    const createSigV4Client = vi.fn<Parameters<typeof createDeployHostKit>[0]["createSigV4Client"]>(() => signer);
    const kit = createDeployHostKit({ fetchFn, sleep, now: () => 902, createSigV4Client,
      createReachability: () => { throw new Error("plugin fetch does not open a reachability connection"); },
    }, { timeouts: { QUICK: 5, DEPLOY: 10, UPLOAD: 20 } });
    await expect(kit.fetch("https://docs.example.test/path?query=ignored", { method: "POST" }, { timeoutMs: 5 })).rejects.toMatchObject({
      message: "fetch timed out after 5ms: https://docs.example.test", cause: deadline,
    });
    await expect(kit.fetch("not a URL", {}, { timeoutMs: 10 })).rejects.toMatchObject({
      message: "fetch timed out after 10ms: the requested server", cause: deadline,
    });
    expect(timeout.mock.calls).toEqual([[5], [10]]);
    expect(fetchFn).toHaveBeenNthCalledWith(1, "https://docs.example.test/path?query=ignored", { method: "POST", signal: timeoutController.signal });
    expect(kit.timeouts).toEqual({ QUICK: 5, DEPLOY: 10, UPLOAD: 20 });
    expect(kit.now?.()).toBe(902);
    await kit.sleep(75);
    expect(sleep).toHaveBeenCalledExactlyOnceWith({ ms: 75 });
    const options = { accessKeyId: "fixture-id", secretAccessKey: "fixture-key", region: "west", service: "blob" };
    expect(kit.createSigV4Client(options)).toBe(signer);
    expect(createSigV4Client).toHaveBeenCalledExactlyOnceWith({ options });
  } finally {
    timeout.mockRestore();
  }
});

it("a ready poll uses default options and returns the normalized URL and host timestamp", async () => {
  const close = vi.fn(async () => {});
  const fetchPort = vi.fn(async () => new Response(null, { status: 200 }));
  const kit = createDeployHostKit({ fetchFn: vi.fn(), now: () => 812, sleep: async () => { throw new Error("a ready deployment must not sleep"); },
    createReachability: () => ({ guard: { assertSafeUrl: ({ raw }) => new URL(raw) }, fetch: fetchPort, close }),
    createSigV4Client: () => ({ fetch: vi.fn(), sign: vi.fn() }),
  });
  expect(await kit.waitForReachableDeploymentUrl(["docs.example.test"]))
    .toEqual({ status: "ready", url: "https://docs.example.test", statusMessage: "Public link is ready.", reachableAt: 812 });
  expect(fetchPort).toHaveBeenCalledExactlyOnceWith({ url: "https://docs.example.test/" }, { init: { method: "HEAD", redirect: "manual", signal: expect.any(AbortSignal) } });
  expect(close).toHaveBeenCalledTimes(1);
});
