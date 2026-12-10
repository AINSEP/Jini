// Ported from the host app's native speech adapter tests with the modules; the host keeps its copies as the consumer check.
/** Contract checks for the native ports, which injected Jini-only fakes cannot exercise. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "vitest";

import { createNativeMacTranscriptionPort, speechHelperSourcePath } from "../native-mac-transcriber.js";
import { buildDefaultTranscriptionPort, type MacSpeechHost } from "../default-transcription-port.js";
import { registerNativeSpeechIpc, MAX_TRANSCRIBE_SAMPLES, type NativeSpeechHost, type NativeSpeechIpcMain } from "../../desktop/index.js";

const HOST: NativeSpeechHost & MacSpeechHost = {
  channelNamespace: "host:speech",
  messages: {
    senderRefused: "host:speech: refused",
    invalidRate: "host:speech: bad rate",
    invalidSamples: "host:speech: bad samples",
    missingSenderGuard: "host:speech: isTrustedSender is required",
    tooManySamples: ({ maxSamples }) => `host:speech: at most ${maxSamples}`,
  },
  transcriptionMessages: {
    unsupportedPlatform: ({ platform }) => `unsupported-platform:${platform}`,
    unavailable: ({ reason }) => `host speech: unavailable (${reason})`,
  },
  mac: {
    binaryPath: "/never/used/helper",
    messages: {
      compilerMissing: "swiftc-not-found: no Swift toolchain on this machine",
      compilerFailed: ({ stderr }) => `swiftc-failed: ${stderr}`,
      invalidOutput: ({ stdout }) => `host speech: non-JSON ${stdout}`,
      cannotTranscribe: ({ reason }) => `host speech: cannot (${reason})`,
      recognitionFailed: ({ reason }) => `host speech: failed (${reason})`,
    },
    tempFilePrefix: "host-speech-",
  },
};

function tempDir({ prefix }: { prefix: string }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("plain Node imports speech channel names from the built desktop entry without loading Electron", () => {
  const stdout = execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === "electron" || specifier.startsWith("electron/")) throw new Error("desktop loaded Electron");
      return next(specifier, context);
    } });
    const { speechChannels } = await import("@jini-ai/voice/desktop");
    console.log(JSON.stringify(speechChannels({ channelNamespace: "host:speech" })));
  `], { cwd: new URL("../../../", import.meta.url), encoding: "utf8", timeout: 15_000 });
  assert.deepEqual(JSON.parse(stdout), { isAvailable: "host:speech:isAvailable", transcribe: "host:speech:transcribe" });
});

test("the native adapter passes WAV bytes and locale to its helper, names scratch audio with the host prefix and removes it",
  { skip: process.platform === "win32", timeout: 15_000 }, async () => {
    const dir = tempDir({ prefix: "host-native-speech-" });
    const binaryPath = path.join(dir, "helper");
    const hash = createHash("sha256").update(fs.readFileSync(speechHelperSourcePath())).digest("hex");
    const cachedBinary = path.join(dir, hash, "helper");
    const tracePath = path.join(dir, "trace.json");
    // A controlled executable speaks the helper protocol; no Swift build or OS recognition runs.
    fs.mkdirSync(path.dirname(cachedBinary));
    fs.writeFileSync(cachedBinary, `#!/usr/bin/env node
const fs = require('node:fs');
const [command, ...args] = process.argv.slice(2);
if (command === 'check') {
  if (args[0] !== 'en-US') process.exit(2);
  process.stdout.write(JSON.stringify({ available: true, reason: null }));
} else if (command === 'transcribe') {
  fs.writeFileSync(${JSON.stringify(tracePath)}, JSON.stringify({ args, bytes: [...fs.readFileSync(args[0])] }));
  process.stdout.write(JSON.stringify({ ok: true, text: 'adapter fixture', elapsedMs: 7 }));
} else process.exit(3);
`, { mode: 0o700 });
    // The injected binaryPath is honoured; fs, execFile, temp naming and locale stay on production paths.
    const port = buildDefaultTranscriptionPort({ platform: "darwin", host: { ...HOST, mac: { ...HOST.mac, binaryPath } } });
    assert.deepEqual(await port.isAvailable(), { available: true, reason: undefined });
    const wavBuffer = new Uint8Array([82, 73, 70, 70, 0, 255]);
    assert.deepEqual(await port.transcribe({ wavBuffer }), { text: "adapter fixture", elapsedMs: 7 });
    const trace = JSON.parse(fs.readFileSync(tracePath, "utf8")) as { args: string[]; bytes: number[] };
    assert.deepEqual(trace.bytes, [...wavBuffer]);
    assert.equal(trace.args[1], "en-US");
    assert.match(path.basename(trace.args[0]!), /^host-speech-[0-9a-f-]{36}\.wav$/);
    assert.equal(path.dirname(trace.args[0]!), os.tmpdir());
    assert.equal(fs.existsSync(trace.args[0]!), false, "scratch recording must be removed");
  });

test("a cold native adapter creates its cache and reports compiler failure without recognition", async () => {
  const dir = tempDir({ prefix: "host-native-cache-" });
  const binaryPath = path.join(dir, "nested", "helper");
  const sourcePath = path.join(dir, "source.swift");
  const source = "// fixture";
  fs.writeFileSync(sourcePath, source);
  const hash = createHash("sha256").update(source).digest("hex");
  const cachedBinary = path.join(path.dirname(binaryPath), hash, "helper");
  const calls: unknown[] = [];
  const compilerFailure = Object.assign(new Error("compiler fixture"), { code: "ENOENT" });
  const port = createNativeMacTranscriptionPort({ ...HOST.mac, binaryPath }, {
    sourcePath,
    execFileAsync: async ({ file, args }) => {
      calls.push([file, args]);
      throw compilerFailure;
    },
  });
  assert.deepEqual(await port.isAvailable(), { available: false, reason: "swiftc-not-found: no Swift toolchain on this machine" });
  assert.deepEqual(calls, [["swiftc", ["-O", sourcePath, "-o", cachedBinary]]]);
  assert.equal(fs.statSync(path.dirname(cachedBinary)).isDirectory(), true);
  assert.equal(fs.existsSync(cachedBinary), false);
});

test("the published Swift helper source resolves through the package's own export", () => {
  const sourcePath = speechHelperSourcePath();
  assert.equal(path.basename(sourcePath), "speech-helper.swift");
  assert.match(fs.readFileSync(sourcePath, "utf8"), /requiresOnDeviceRecognition = true/);
});

test("unsupported default speech is unavailable with the host's wording and IPC disposal removes both native channels", async () => {
  const port = buildDefaultTranscriptionPort({ platform: "linux", host: HOST });
  assert.deepEqual(await port.isAvailable(), { available: false, reason: "unsupported-platform:linux" });
  await assert.rejects(port.transcribe({ wavBuffer: Buffer.alloc(0) }), /^Error: host speech: unavailable \(unsupported-platform:linux\)$/);
  const registered: string[] = [];
  const removed: string[] = [];
  const dispose = registerNativeSpeechIpc({
    ipcMain: { handle: (channel) => { registered.push(channel); }, removeHandler: (channel) => { removed.push(channel); } },
    isTrustedSender: () => true,
    host: HOST, port,
  });
  dispose();
  assert.deepEqual(registered, ["host:speech:isAvailable", "host:speech:transcribe"], "channels use the injected namespace");
  assert.deepEqual(removed, registered);
});

test("Electron's positional (event, samples, sampleRate) payload reaches the port; untrusted senders are refused first", async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const seen: unknown[] = [];
  registerNativeSpeechIpc({
    ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn as (...args: unknown[]) => unknown); } },
    isTrustedSender: ({ senderUrl }) => senderUrl === "app://ok/",
    host: HOST, port: { isAvailable: async () => ({ available: true }), transcribe: async ({ wavBuffer }) => { seen.push(wavBuffer.length); return { text: "hi", elapsedMs: 1 }; } },
  });
  const transcribe = [...handlers.entries()].find(([channel]) => channel.endsWith("transcribe"))![1];
  assert.deepEqual(await transcribe({ senderFrame: { url: "app://ok/" } }, [0, 0.5], 16000), { text: "hi", elapsedMs: 1 });
  assert.equal(seen.length, 1);
  await assert.rejects(async () => transcribe({ senderFrame: { url: "https://evil/" } }, [0], 16000), /host:speech: refused/);
});

test("a missing sender guard fails before IPC registration, with the host's message", () => {
  assert.throws(() => registerNativeSpeechIpc({ ipcMain: { handle: () => undefined }, host: HOST } as never), /^Error: host:speech: isTrustedSender is required$/);
  assert.equal(MAX_TRANSCRIBE_SAMPLES, 48_000 * 60 * 5);
});

test("the native binding uses the platform default port and can dispose without a removeHandler hook", async () => {
  const handlers = new Map<string, Parameters<NativeSpeechIpcMain["handle"]>[1]>();
  const dispose = registerNativeSpeechIpc({
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); } },
    isTrustedSender: ({ senderUrl }) => senderUrl === "app://ok/",
    host: HOST, port: buildDefaultTranscriptionPort({ platform: "linux", host: HOST }),
  });
  assert.deepEqual([...handlers.keys()], ["host:speech:isAvailable", "host:speech:transcribe"]);
  const availability = handlers.get("host:speech:isAvailable");
  assert.ok(availability);
  assert.deepEqual(await availability({ senderFrame: { url: "app://ok/" } }),
    { available: false, reason: "unsupported-platform:linux" });
  assert.doesNotThrow(dispose);
});

test.each(["host config", "binary path override"])("the native binding stages ASAR source in the writable cache from %s",
  { skip: process.platform === "win32", timeout: 15_000 }, async (configuredBy) => {
    const dir = tempDir({ prefix: "host-asar-speech-" });
    const sourcePath = path.join(dir, "app.asar", "node_modules", "voice", "speech-helper.swift");
    const binaryPath = path.join(dir, "cache", "v3", "helper");
    const compilerPath = path.join(dir, "swiftc");
    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    fs.copyFileSync(speechHelperSourcePath(), sourcePath);
    // A directory simulates Electron's readable archive path; native swiftc cannot use that path.
    fs.writeFileSync(compilerPath, `#!/usr/bin/env node
const fs = require('node:fs');
const [opt, source, out, binary] = process.argv.slice(2);
if (opt !== '-O' || out !== '-o' || source.includes('app.asar') || source !== binary + '.swift') process.exit(2);
if (!fs.readFileSync(source, 'utf8').includes('requiresOnDeviceRecognition = true')) process.exit(3);
const fixture = '#!/usr/bin/env node\\nprocess.stdout.write(JSON.stringify({ available: true }));';
fs.writeFileSync(binary, fixture, { mode: 0o700 });
`, { mode: 0o700 });
    const paths = configuredBy === "binary path override"
      ? { config: path.join(dir, "app.asar", "helper"), overrides: { binaryPath } }
      : { config: binaryPath, overrides: {} };
    const port = createNativeMacTranscriptionPort({ ...HOST.mac, binaryPath: paths.config }, {
      sourcePath, compilerPath, ...paths.overrides,
    });
    assert.deepEqual(await port.isAvailable(), { available: true, reason: undefined });
    assert.equal(fs.existsSync(path.join(dir, "app.asar", "helper.swift")), false);
  });

test("the native helper cache reuses identical Swift bytes and recompiles for changed bytes at the same source path", async () => {
  const dir = tempDir({ prefix: "host-swift-cache-key-" });
  const sourcePath = path.join(dir, "source.swift");
  const binaryPath = path.join(dir, "cache", "helper");
  const outputs: string[] = [];
  const makePort = () => createNativeMacTranscriptionPort({ ...HOST.mac, binaryPath }, {
    sourcePath,
    execFileAsync: async ({ file, args }) => {
      if (file === "swiftc") {
        const output = args[3]!;
        assert.deepEqual(args, ["-O", sourcePath, "-o", output]);
        fs.copyFileSync(sourcePath, output);
        outputs.push(output);
        return { stdout: "" };
      }
      assert.deepEqual(args, ["check", "en-US"]);
      return { stdout: JSON.stringify({ available: true, reason: fs.readFileSync(file, "utf8") }) };
    },
  });

  const first = "// first helper";
  const second = "// updated helper";
  fs.writeFileSync(sourcePath, first);
  assert.deepEqual(await makePort().isAvailable(), { available: true, reason: first });
  fs.writeFileSync(sourcePath, first);
  assert.deepEqual(await makePort().isAvailable(), { available: true, reason: first });
  assert.equal(outputs.length, 1, "identical contents should be a cache hit");

  fs.writeFileSync(sourcePath, second);
  assert.deepEqual(await makePort().isAvailable(), { available: true, reason: second });
  assert.deepEqual(outputs, [first, second].map(source => {
    const hash = createHash("sha256").update(source).digest("hex");
    return path.join(path.dirname(binaryPath), hash, path.basename(binaryPath));
  }));
});
