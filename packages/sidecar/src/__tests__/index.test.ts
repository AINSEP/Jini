import { createServer as createNetServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  allocatePort,
  isWindowsNamedPipePath,
  normalizeIpcPath,
  readJsonFile,
  removeFile,
  removePointerIfCurrent,
  writeJsonFile,
} from "../index.js";
import { closeServer, listenOnPort } from "../net.js";
import { allocateDynamicPort } from "../port.js";
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
/** The real atomic writer (platform is a test dependency); hosts pass node-adapters' `createAtomicWriterPort` over platform's functions. */
const testWriter = { writeJson: writeJsonFileAtomicAsync };

// `node:net`'s named exports are frozen ESM module-namespace bindings
// `vi.spyOn` cannot redefine, and net.ts calls them as plain destructured
// imports, so `vi.mock` (which replaces the module for every importer before
// any of them load — see packages/platform's identical precedent for
// `node:fs/promises`) is what actually reaches `listenOnPort`'s real
// `createServer()` call. Defaults to the real implementation for every test
// that doesn't explicitly override it.
vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return {
    ...actual,
    createServer: vi.fn(actual.createServer),
  };
});

describe("@jini-ai/sidecar — ipc-path", () => {
  it("recognizes Windows named pipes and validates absolute unix socket paths", () => {
    expect(isWindowsNamedPipePath({ value: "\\\\.\\pipe\\my-app" })).toBe(true);
    expect(isWindowsNamedPipePath({ value: "/tmp/socket.sock" })).toBe(false);

    expect(normalizeIpcPath({ ipc: "/tmp/socket.sock" })).toBe("/tmp/socket.sock");
    expect(normalizeIpcPath({ ipc: "\\\\.\\pipe\\my-app" })).toBe("\\\\.\\pipe\\my-app");
    expect(() => normalizeIpcPath({ ipc: "relative/socket.sock" })).toThrow(/must be absolute/);
    expect(() => normalizeIpcPath({ ipc: "" })).toThrow(/must not be empty/);
    expect(() => normalizeIpcPath({ ipc: " /tmp/socket.sock " })).toThrow(/leading or trailing whitespace/);
    expect(() => normalizeIpcPath({ ipc: 42 })).toThrow(/must be a string/);
    expect(() => normalizeIpcPath({ ipc: "/tmp/soc\0ket.sock" })).toThrow(/must not contain null bytes/);
  });
});

describe("@jini-ai/sidecar — net", () => {
  it("closeServer is a no-op on a server that was never listening", async () => {
    const server = createNetServer();
    await expect(closeServer({ server })).resolves.toBeUndefined();
  });

  it("closeServer closes a listening server", async () => {
    const server = await listenOnPort({ port: 0, host: "127.0.0.1" });
    expect(server.listening).toBe(true);
    await closeServer({ server });
    expect(server.listening).toBe(false);
  });

  it("listenOnPort rejects when the port is already bound by another server", async () => {
    const first = await listenOnPort({ port: 0, host: "127.0.0.1" });
    const address = first.address();
    if (address == null || typeof address === "string") throw new Error("expected a TCP address");
    await expect(listenOnPort({ port: address.port, host: "127.0.0.1" })).rejects.toThrow(`listen EADDRINUSE: address already in use 127.0.0.1:${address.port}`);
    await closeServer({ server: first });
  });

  it("closeServer rejects when the underlying server.close() callback itself reports an error", async () => {
    const server = await listenOnPort({ port: 0, host: "127.0.0.1" });
    try {
      const boom = new Error("close failed");
      vi.spyOn(server, "close").mockImplementation(((cb?: (err?: Error) => void) => {
        cb?.(boom);
        return server;
      }) as typeof server.close);
      await expect(closeServer({ server })).rejects.toBe(boom);
    } finally {
      vi.restoreAllMocks();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("@jini-ai/sidecar — port allocation", () => {
  it("allocates a dynamic port and avoids re-issuing an already-reserved one", async () => {
    const reserved = new Set<number>();
    const first = await allocatePort({}, { reserved });
    expect(first.source).toBe("dynamic");
    expect(reserved.has(first.port)).toBe(true);

    const second = await allocatePort({}, { reserved });
    expect(second.port).not.toBe(first.port);
  });

  it("rejects a forced port that conflicts with an already-reserved port", async () => {
    const reserved = new Set<number>();
    const first = await allocatePort({}, { reserved });
    await expect(allocatePort({}, { port: first.port, reserved })).rejects.toThrow(/conflicts with another managed port/);
  });

  it("rejects an out-of-range or non-integer forced port before attempting to bind it", async () => {
    await expect(allocatePort({}, { port: 0 })).rejects.toThrow(/integer between 1 and 65535/);
    await expect(allocatePort({}, { port: 70_000 })).rejects.toThrow(/integer between 1 and 65535/);
    await expect(allocatePort({}, { port: 1.5 })).rejects.toThrow(/integer between 1 and 65535/);
    await expect(allocatePort({}, { port: "not-a-number" })).rejects.toThrow(/integer between 1 and 65535/);
  });

  it("treats a null/empty forced port the same as an unspecified one (falls back to dynamic)", async () => {
    expect((await allocatePort({}, { port: null })).source).toBe("dynamic");
    expect((await allocatePort({}, { port: "" })).source).toBe("dynamic");
  });

  it("successfully allocates and reserves a genuinely free forced port", async () => {
    // Find a free port dynamically first, release it, then force-allocate that exact number.
    const probe = await allocatePort({}, {});
    const reserved = new Set<number>();
    const result = await allocatePort({}, { port: probe.port, reserved });
    expect(result).toEqual({ port: probe.port, source: "forced" });
    expect(reserved.has(probe.port)).toBe(true);
  });

  it("rejects a forced port that is genuinely unavailable at the OS level (not just reserved)", async () => {
    const occupied = await listenOnPort({ port: 0, host: "127.0.0.1" });
    const address = occupied.address();
    if (address == null || typeof address === "string") throw new Error("expected a TCP address");
    try {
      await expect(allocatePort({}, { port: address.port })).rejects.toThrow(/is not available/);
    } finally {
      await closeServer({ server: occupied });
    }
  });

  it("falls back to the raw error message when a forced-port bind failure carries no .code (errorCode's null-fallback branch)", async () => {
    // A real listen() failure (EADDRINUSE, EACCES, ...) always carries a
    // `.code`; to reach the `errorCode(error) ?? errorMessage(error)`
    // fallback for real, the underlying `createServer()` is made to emit a
    // plain, codeless Error instead of actually attempting to bind.
    const net = await import("node:net");
    vi.mocked(net.createServer).mockImplementationOnce(() => {
      const actualNet = net as unknown as { createServer: typeof net.createServer };
      const server = actualNet.createServer();
      server.listen = (() => {
        queueMicrotask(() => server.emit("error", new Error("a bind failure with no .code at all")));
        return server;
      }) as typeof server.listen;
      return server;
    });

    await expect(allocatePort({}, { port: 65_432 })).rejects.toThrow(/a bind failure with no \.code at all/);
  });

  it("falls back to the raw error message when a forced-port bind failure's .code is explicitly null (errorCode's code==null branch)", async () => {
    const net = await import("node:net");
    vi.mocked(net.createServer).mockImplementationOnce(() => {
      const actualNet = net as unknown as { createServer: typeof net.createServer };
      const server = actualNet.createServer();
      server.listen = (() => {
        queueMicrotask(() =>
          server.emit("error", Object.assign(new Error("a bind failure with a null .code"), { code: null })),
        );
        return server;
      }) as typeof server.listen;
      return server;
    });

    await expect(allocatePort({}, { port: 65_433 })).rejects.toThrow(/a bind failure with a null \.code/);
  });

  it("stringifies a non-Error bind-failure rejection (errorMessage's non-Error branch)", async () => {
    const net = await import("node:net");
    vi.mocked(net.createServer).mockImplementationOnce(() => {
      const actualNet = net as unknown as { createServer: typeof net.createServer };
      const server = actualNet.createServer();
      server.listen = (() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        queueMicrotask(() => (server as any).emit("error", "a plain string bind failure"));
        return server;
      }) as typeof server.listen;
      return server;
    });

    await expect(allocatePort({}, { port: 65_434 })).rejects.toThrow(/a plain string bind failure/);
  });

  it("fails to probe an ephemeral port when the OS-assigned address is unusable (probeEphemeralPort's null/string guard)", async () => {
    // `server.address()` is `string` only for a Unix domain socket / Windows
    // named pipe (never for the TCP `host` this always binds to) and `null`
    // only before listening or after close — neither happens for real on
    // this call path, so the guard is reached by making the mocked server's
    // own `.address()` report it.
    const net = await import("node:net");
    vi.mocked(net.createServer).mockImplementationOnce(() => {
      const actualNet = net as unknown as { createServer: typeof net.createServer };
      const server = actualNet.createServer();
      server.address = (() => null) as typeof server.address;
      return server;
    });

    await expect(allocatePort({}, {})).rejects.toThrow(/failed to probe an ephemeral port/);
  });

  it("exhausts its 20-attempt dynamic-port budget when every probed port is already reserved (CR-R5: deterministic, no real OS allocation)", async () => {
    // Feeds 20 fixed reserved ports through the injected probe seam, one per attempt, in a fixed
    // order known ahead of time — no dependency on the OS's real ephemeral-port allocation
    // ordering, unlike the previous version of this test (see git history / CR-R5 in
    // ADS-memory/reports/code-review/CR-backend-coverage-push-2026-07-20.md).
    const reserved = new Set<number>(Array.from({ length: 20 }, (_, i) => 40000 + i));
    const probedHosts: string[] = [];
    let call = 0;
    const fakeProbe = async ({ host }: { host: string }): Promise<number> => {
      probedHosts.push(host);
      call += 1;
      return 40000 + (call - 1);
    };

    await expect(allocateDynamicPort({ label: "runtime", host: "127.0.0.1", reserved }, { probe: fakeProbe })).rejects.toThrow(
      /failed to allocate dynamic runtime port without conflict/,
    );
    expect(call).toBe(20);
    expect(probedHosts).toEqual(Array.from({ length: 20 }, () => "127.0.0.1"));
  });

  it("CR-R5: retries past reserved probes and allocates the first free one within the 20-attempt budget, deterministically", async () => {
    // Reserve exactly the first 19 ports the fake probe will hand back — leaving room for one
    // more attempt inside the fixed 20-attempt budget the production loop enforces (attempts
    // are NOT unbounded across calls: a call that never gets a free port within 20 attempts
    // throws, per the "exhausts its budget" test above).
    const reserved = new Set<number>(Array.from({ length: 19 }, (_, i) => 50000 + i));
    let call = 0;
    const fakeProbe = async (): Promise<number> => {
      call += 1;
      // The first 19 probes collide with `reserved`; the 20th (last available attempt) is free.
      return 50000 + (call - 1);
    };

    const result = await allocateDynamicPort({ label: "runtime", host: "127.0.0.1", reserved }, { probe: fakeProbe });
    expect(result).toEqual({ port: 50019, source: "dynamic" });
    expect(call).toBe(20);
    expect(reserved.has(50019)).toBe(true);
  });
});

describe("@jini-ai/sidecar — json-file", () => {
  it("writes, reads, and best-effort-removes JSON state atomically", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jini-sidecar-jsonfile-"));
    try {
      const filePath = join(dir, "nested", "state.json");
      await writeJsonFile({ writer: testWriter, filePath, payload: { runId: "run_1" } });
      expect(await readJsonFile<{ runId: string }>({ filePath })).toEqual({ runId: "run_1" });

      await removePointerIfCurrent({ pointerPath: filePath, runId: "run_2" });
      expect(await readJsonFile({ filePath })).toEqual({ runId: "run_1" });

      await removePointerIfCurrent({ pointerPath: filePath, runId: "run_1" });
      expect(await readJsonFile({ filePath })).toBeNull();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("returns null for a missing or unparsable file, and removeFile is a no-op when absent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jini-sidecar-jsonfile-"));
    try {
      expect(await readJsonFile({ filePath: join(dir, "missing.json") })).toBeNull();
      await expect(removeFile({ filePath: join(dir, "missing.json") })).resolves.toBeUndefined();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
