import { once } from "node:events";
import type { RequestListener } from "node:http";
import { createServer } from "node:https";
import { getCACertificates, setDefaultCACertificates, type TLSSocket } from "node:tls";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import type { PinnedPeer, StrictSend } from "@jini-ai/core/contracts/runtime";
import { LEAF_CERT, LEAF_KEY, ROOT_CERT } from "../../../net/__tests__/fixtures/local-probe-tls.js";
import { createStrictPinnedTransport } from "../index.js";

async function withSocket(handler: RequestListener, check: (peer: PinnedPeer, getSends: () => number) => Promise<void>) {
  const original = getCACertificates("default");
  setDefaultCACertificates([...original, ROOT_CERT]);
  let sends = 0;
  const server = createServer({ key: LEAF_KEY, cert: LEAF_CERT }, (request, response) => {
    sends++;
    handler(request, response);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    await check({ ip: "127.0.0.1", port, authority: `localhost:${port}`, tlsServerName: "localhost" }, () => sends);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setDefaultCACertificates(original);
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function requestFor(peer: PinnedPeer, options: Partial<StrictSend> = {}): StrictSend {
  const bytes = Uint8Array.of(0, 231, 0, 255);
  return {
    method: "POST", url: `https://${peer.authority}/path?b=2&a=1`, bytes,
    headers: { host: peer.authority, "content-length": String(bytes.length) },
    redirect: "error", signal: new AbortController().signal, timeoutMs: 3_000,
    limits: { upload: bytes.length, encoded: bytes.length, decoded: bytes.length },
    ...options,
  };
}

it("dials the supplied IP with original SNI and sends exactly the supplied bytes and headers", async () => {
  let captured: unknown;
  await withSocket((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (chunk: Buffer) => parts.push(chunk));
    request.on("end", () => {
      captured = { path: request.url, headers: request.headers, sni: (request.socket as TLSSocket).servername, bytes: Buffer.concat(parts) };
      response.end(Buffer.concat(parts));
    });
  }, async (peer, sends) => {
    const request = requestFor(peer);
    const reply = await createStrictPinnedTransport().sendOnce(request, peer);
    expect(captured).toEqual({ path: "/path?b=2&a=1", headers: request.headers, sni: "localhost", bytes: Buffer.from(request.bytes) });
    expect(reply).toEqual({ status: 200, bytes: Buffer.from(request.bytes) });
    expect(sends()).toBe(1);
  });
});

it("refuses over-cap uploads and mismatched framing before opening a socket", async () => {
  await withSocket((_request, response) => response.end(), async (peer, sends) => {
    const transport = createStrictPinnedTransport();
    const request = requestFor(peer);
    await expect(transport.sendOnce({ ...request, limits: { ...request.limits, upload: 3 } }, peer))
      .rejects.toThrow("Invalid strict HTTP upload length.");
    await expect(transport.sendOnce({ ...request, headers: { ...request.headers, "content-length": "1" } }, peer))
      .rejects.toThrow("Invalid strict HTTP upload length.");
    expect(sends()).toBe(0);
  });
});

it.each([300, 304, 307, 399])("refuses HTTP %i on headers without waiting for a body or replaying", async (status) => {
  await withSocket((_request, response) => {
    response.writeHead(status, { location: "/other" });
    response.flushHeaders();
  }, async (peer, sends) => {
    await expect(createStrictPinnedTransport().sendOnce(requestFor(peer), peer)).rejects.toThrow("HTTP redirect refused.");
    expect(sends()).toBe(1);
  });
});

it("never retries a disconnected write", async () => {
  await withSocket((request) => request.socket.destroy(), async (peer, sends) => {
    await expect(createStrictPinnedTransport().sendOnce(requestFor(peer), peer)).rejects.toThrow("socket hang up");
    expect(sends()).toBe(1);
  });
});

it("accepts both exact compression caps and independently refuses expansion and encoded excess", async () => {
  const decoded = Buffer.alloc(1024, 42);
  const encoded = gzipSync(decoded);
  await withSocket((_request, response) => {
    response.setHeader("content-encoding", "gzip");
    response.write(encoded);
    response.end();
  }, async (peer, sends) => {
    const transport = createStrictPinnedTransport();
    const limits = { upload: 4, encoded: encoded.length, decoded: decoded.length };
    expect(await transport.sendOnce(requestFor(peer, { limits }), peer)).toEqual({ status: 200, bytes: decoded });
    await expect(transport.sendOnce(requestFor(peer, { limits: { ...limits, decoded: decoded.length - 1 } }), peer))
      .rejects.toThrow("Decoded response exceeded the byte limit.");
    await expect(transport.sendOnce(requestFor(peer, { limits: { ...limits, encoded: encoded.length - 1 } }), peer))
      .rejects.toThrow("Encoded response exceeded the byte limit.");
    expect(sends()).toBe(3);
  });
});

it("rejects a declared oversize before reading and a short body that lies about its length", async () => {
  let answer = 0;
  await withSocket((_request, response) => {
    response.setHeader("content-length", answer++ ? 4 : 5);
    response.setHeader("connection", "close");
    response.end("!");
  }, async (peer, sends) => {
    const transport = createStrictPinnedTransport();
    await expect(transport.sendOnce(requestFor(peer), peer)).rejects.toThrow("Encoded response exceeded the byte limit.");
    await expect(transport.sendOnce(requestFor(peer), peer)).rejects.toThrow("aborted");
    expect(sends()).toBe(2);
  });
});

it("rejects malformed compression with no partial success", async () => {
  await withSocket((_request, response) => {
    response.setHeader("content-encoding", "gzip");
    response.end("oops");
  }, async (peer, sends) => {
    await expect(createStrictPinnedTransport().sendOnce(requestFor(peer), peer)).rejects.toThrow("incorrect header check");
    expect(sends()).toBe(1);
  });
});

it("destroys a partial response on cancellation", async () => {
  const aborter = new AbortController();
  const started = deferred();
  const closed = deferred();
  await withSocket((_request, response) => {
    response.once("close", closed.resolve);
    response.write("ok", () => started.resolve());
  }, async (peer, sends) => {
    const run = createStrictPinnedTransport().sendOnce(requestFor(peer, { signal: aborter.signal }), peer);
    await started.promise;
    aborter.abort();
    await expect(run).rejects.toThrow(/aborted/i);
    await closed.promise;
    expect(sends()).toBe(1);
  });
});

it("destroys the socket when a partial response exceeds the total deadline", async () => {
  const closed = deferred();
  await withSocket((_request, response) => {
    response.once("close", closed.resolve);
    response.write("ok");
  }, async (peer, sends) => {
    await expect(createStrictPinnedTransport().sendOnce(requestFor(peer, { timeoutMs: 500 }), peer))
      .rejects.toThrow("Strict HTTP request timed out.");
    await closed.promise;
    expect(sends()).toBe(1);
  });
});

it("treats HEAD representation headers as metadata and preserves an empty query marker", async () => {
  let captured: string | undefined;
  await withSocket((request, response) => {
    captured = request.url;
    response.writeHead(200, { "content-length": 99, "content-encoding": "br" });
    response.end();
  }, async (peer, sends) => {
    const result = await createStrictPinnedTransport().sendOnce(requestFor(peer, {
      method: "HEAD", bytes: new Uint8Array(), headers: { host: peer.authority, "content-length": "0" },
      url: `https://${peer.authority}/path?`,
    }), peer);
    expect(result).toEqual({ status: 200, bytes: Buffer.alloc(0) });
    expect(captured).toBe("/path?");
    expect(sends()).toBe(1);
  });
});

it("refuses unsupported content codings and HTTP protocols outside the strict adapter", async () => {
  await withSocket((_request, response) => {
    response.setHeader("content-encoding", "unknown");
    response.end("ok");
  }, async (peer, sends) => {
    const transport = createStrictPinnedTransport();
    await expect(transport.sendOnce(requestFor(peer), peer)).rejects.toThrow("Unsupported response content encoding.");
    await expect(transport.sendOnce(requestFor(peer, { url: `http://${peer.authority}/path` }), peer))
      .rejects.toThrow("Invalid strict HTTPS target.");
    expect(sends()).toBe(1);
  });
});
