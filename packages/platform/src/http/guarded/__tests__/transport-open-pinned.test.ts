import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { FetchHttpTransportAdapter } from "../transport.fetch.js";

function responseStream({ encoding, headers = {}, statusCode = 200 }: { encoding?: BufferEncoding; headers?: IncomingHttpHeaders; statusCode?: number } = {}): PassThrough & IncomingMessage {
  const res = (encoding === undefined
    ? new PassThrough()
    : new PassThrough({ encoding })) as PassThrough & IncomingMessage;
  res.headers = headers;
  res.statusCode = statusCode;
  return res;
}

function clientRequestDouble(onEnd: () => void, onDestroy: () => void = () => {}): ClientRequest {
  const clientRequest = new EventEmitter() as ClientRequest;
  clientRequest.write = (() => true) as ClientRequest["write"];
  clientRequest.destroy = (() => { onDestroy(); return clientRequest; }) as ClientRequest["destroy"];
  clientRequest.end = (() => { queueMicrotask(onEnd); return clientRequest; }) as ClientRequest["end"];
  return clientRequest;
}

test("openPinned exposes status and headers before the body arrives and dials the pinned IP with the original authority", async () => {
  const seen: { secure: boolean; options: RequestOptions }[] = [];
  const res = responseStream({ headers: { "content-type": "application/octet-stream", "x-part": "0" }, statusCode: 206 });
  const payload = Buffer.from([0x00, 0x80, 0xff, 0xc3, 0x28, 0xfe, 0x01]);
  const transport = new FetchHttpTransportAdapter({}, {
    request: ({ secure, options, onResponse }) => {
      seen.push({ secure, options });
      return clientRequestDouble(() => onResponse(res));
    },
  });
  const body = await transport.openPinned({
    request: { method: "GET", url: "https://provider.example/stream/data?x=1", headers: { accept: "application/octet-stream" }, timeoutMs: 500 },
    peer: { ip: "203.0.113.7", port: 443, authority: "provider.example", tlsServerName: "provider.example" },
  });
  expect(seen).toEqual([{ secure: true, options: {
    method: "GET", host: "203.0.113.7", port: 443, path: "/stream/data?x=1",
    headers: { accept: "application/octet-stream", host: "provider.example" }, timeout: 500, servername: "provider.example",
  } }]);
  expect(body.status).toBe(206);
  expect(body.headers).toEqual({ "content-type": "application/octet-stream", "x-part": "0" });
  expect(res.readableLength).toBe(0);

  res.write(payload.subarray(0, 2));
  res.write(payload.subarray(2, 6));
  res.write(payload.subarray(6));
  res.end();
  const received: Uint8Array[] = [];
  for await (const chunk of body.body) received.push(chunk);
  expect(Buffer.concat(received)).toEqual(payload);
});

test("string chunks from a decoded response are re-encoded to their UTF-8 bytes", async () => {
  const res = responseStream({ encoding: "utf8" });
  const transport = new FetchHttpTransportAdapter({}, {
    request: ({ onResponse }) => clientRequestDouble(() => onResponse(res)),
  });
  const body = await transport.openPinned({
    request: { method: "GET", url: "http://provider.example/text", headers: {}, timeoutMs: 500 },
    peer: { ip: "203.0.113.7", port: 80, authority: "provider.example", tlsServerName: undefined },
  });
  res.write("héllo ");
  res.write("wörld");
  res.end();
  const received: Uint8Array[] = [];
  for await (const chunk of body.body) received.push(chunk);
  expect(Buffer.concat(received)).toEqual(Buffer.from("héllo wörld", "utf8"));
});

test("a split gzip response decodes to the exact payload while the consumer pulls", async () => {
  const res = responseStream({ headers: { "content-encoding": "gzip" } });
  const payload = Buffer.from("The quick brown fox jumps over the lazy dog. 日本語 ✓\n".repeat(40), "utf8");
  const compressed = gzipSync(payload);
  const third = Math.floor(compressed.length / 3);
  const transport = new FetchHttpTransportAdapter({}, {
    request: ({ onResponse }) => clientRequestDouble(() => onResponse(res)),
  });
  const body = await transport.openPinned({
    request: { method: "GET", url: "https://provider.example/archive.gz", headers: {}, timeoutMs: 500 },
    peer: { ip: "203.0.113.7", port: 443, authority: "provider.example", tlsServerName: "provider.example" },
  });
  expect(body.headers["content-encoding"]).toBe("gzip");
  res.write(compressed.subarray(0, third));
  res.write(compressed.subarray(third, third * 2));
  res.write(compressed.subarray(third * 2));
  res.end();
  const received: Uint8Array[] = [];
  for await (const chunk of body.body) received.push(chunk);
  expect(Buffer.concat(received)).toEqual(payload);
});

test("a compressed source failure is forwarded to an already pending body read", async () => {
  const res = responseStream({ headers: { "content-encoding": "gzip" } });
  const failure = new Error("upstream reset while streaming gzip");
  const transport = new FetchHttpTransportAdapter({}, {
    request: ({ onResponse }) => clientRequestDouble(() => onResponse(res)),
  });
  const body = await transport.openPinned({
    request: { method: "GET", url: "https://provider.example/archive.gz", headers: {}, timeoutMs: 500 },
    peer: { ip: "203.0.113.7", port: 443, authority: "provider.example", tlsServerName: "provider.example" },
  });
  const iterator = body.body[Symbol.asyncIterator]();
  const pending = iterator.next();
  const rejection = expect(pending).rejects.toBe(failure);
  res.destroy(failure);
  await rejection;
});

test("close before consumption destroys the response and the client request", async () => {
  const res = responseStream();
  let clientDestroyed = 0;
  const transport = new FetchHttpTransportAdapter({}, {
    request: ({ onResponse }) => clientRequestDouble(() => onResponse(res), () => { clientDestroyed += 1; }),
  });
  const body = await transport.openPinned({
    request: { method: "GET", url: "https://provider.example/redirect", headers: {}, timeoutMs: 500 },
    peer: { ip: "203.0.113.7", port: 443, authority: "provider.example", tlsServerName: "provider.example" },
  });
  expect(res.destroyed).toBe(false);
  body.close();
  expect(res.destroyed).toBe(true);
  expect(clientDestroyed).toBe(1);
});

test("close in finally after a partial decoded read destroys the response and the client request", async () => {
  const res = responseStream({ headers: { "content-encoding": "gzip" } });
  const payload = Buffer.from("0123456789abcdef".repeat(2048), "utf8");
  let clientDestroyed = 0;
  const transport = new FetchHttpTransportAdapter({}, {
    request: ({ onResponse }) => clientRequestDouble(() => onResponse(res), () => { clientDestroyed += 1; }),
  });
  const body = await transport.openPinned({
    request: { method: "GET", url: "https://provider.example/stream.gz", headers: {}, timeoutMs: 500 },
    peer: { ip: "203.0.113.7", port: 443, authority: "provider.example", tlsServerName: "provider.example" },
  });
  res.write(gzipSync(payload));
  const iterator = body.body[Symbol.asyncIterator]();
  try {
    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(res.destroyed).toBe(false);
  } finally {
    body.close();
  }
  expect(res.destroyed).toBe(true);
  expect(clientDestroyed).toBe(1);
});
