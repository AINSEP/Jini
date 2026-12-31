/**
 * Exercise bundled CommonJS as Electron actually loads it. The package must be inlined,
 * and the restricted sandbox must require only Electron at runtime.
 */
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, test } from "vitest";

const NAMESPACE = "test:speech";
let compiledText: string;

// Electron's sandbox neither strips TypeScript nor accepts ESM. Its restricted require
// cannot resolve relative imports, so package code must leave only Electron as a dependency.
beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `import { exposeNativeSpeechBridge } from "../index.js";
exposeNativeSpeechBridge({ channelNamespace: "${NAMESPACE}", globalName: "testVoice" });`,
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    },
    bundle: true, platform: "node", format: "cjs", external: ["electron"], write: false,
  });
  compiledText = result.outputFiles[0]!.text;
});

/** Block comments are stripped so a comment that mentions a require is not mistaken for one. */
function requiredSpecifiers(source: string): string[] {
  const withoutBlockComments = source.replace(/\/\*[\s\S]*?\*\//g, "");
  // Group 1 is not optional, so every match carries it.
  return [...withoutBlockComments.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]!);
}

test("the compiled preload requires only Electron at runtime", () => {
  assert.deepEqual(requiredSpecifiers(compiledText), ["electron"]);
});

test("compiled voice bridge exposes only speech, preserves positional payload and relays IPC results", async () => {
  const exposed: Record<string, { isAvailable(): Promise<unknown>; transcribe(args: { samples: Float32Array; sampleRate: number }): Promise<unknown> }> = {};
  const invokes: unknown[][] = [];
  const availability = { available: true };
  const transcription = { text: "hello", elapsedMs: 7 };
  const electron = {
    contextBridge: { exposeInMainWorld: (key: string, value: typeof exposed[string]) => { exposed[key] = value; } },
    ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => {
      invokes.push([channel, ...args]);
      return channel === `${NAMESPACE}:isAvailable` ? availability : transcription;
    } },
  };
  const requireStub = (specifier: string) => {
    assert.equal(specifier, "electron");
    return electron;
  };
  // Electron's sandbox loader supplies fresh CommonJS module/exports objects. Any other
  // free name that the compiled output grows throws here just as in the sandbox.
  const moduleExports = {};
  vm.runInNewContext(compiledText, { require: requireStub, exports: moduleExports, module: { exports: moduleExports } });

  assert.deepEqual(Object.keys(exposed), ["testVoice"]);
  const bridge = exposed.testVoice!;
  assert.deepEqual(Object.keys(bridge).sort(), ["isAvailable", "openStream", "transcribe"]);
  assert.equal(await bridge.isAvailable(), availability);
  const samples = new Float32Array([0.1, -0.2]);
  assert.equal(await bridge.transcribe({ samples, sampleRate: 16000 }), transcription);
  assert.deepEqual(invokes, [[`${NAMESPACE}:isAvailable`], [`${NAMESPACE}:transcribe`, samples, 16000]]);
  assert.equal(invokes[1]![1], samples);
});
