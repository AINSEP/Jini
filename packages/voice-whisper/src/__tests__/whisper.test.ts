import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { assertTranscriptionFixture } from "@jini-ai/voice/testing";
import { createWhisperTranscriptionPort } from "../index.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

it.skipIf(process.platform === "win32")("passes the WAV to the local CLI and removes its temporary files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-whisper-test-"));
  directories.push(directory);
  const executablePath = join(directory, "fake whisper");
  const modelPath = join(directory, "fake model");
  const argsPath = join(directory, "last-args.json");
  await writeFile(modelPath, "fixture");
  await writeFile(executablePath, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args[args.indexOf("-f") + 1];
const output = args[args.indexOf("-of") + 1];
fs.writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify({ args, input, output }));
if (fs.readFileSync(input).subarray(0, 4).toString() !== "RIFF") process.exit(2);
fs.writeFileSync(output + ".txt", " test tone\\n");
`, { mode: 0o700 });
  const wavBuffer = await readFile(new URL("../../../voice/fixtures/tone.wav", import.meta.url));
  const port = createWhisperTranscriptionPort({ executablePath, modelPath, language: "auto" });
  const result = await assertTranscriptionFixture(port, { wavBuffer, expectedText: "test tone" });
  expect(result.text).toBe("test tone");
  const { args, input, output } = JSON.parse(await readFile(argsPath, "utf8"));
  expect(args).toEqual(["-m", modelPath, "-f", input, "-l", "auto", "-otxt", "-of", output]);
  await expect(readFile(input)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(`${output}.txt`)).rejects.toMatchObject({ code: "ENOENT" });
});

it("reports unavailable when the executable or model is missing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-whisper-missing-"));
  directories.push(directory);
  const port = createWhisperTranscriptionPort({
    executablePath: join(directory, "missing CLI"),
    modelPath: join(directory, "missing model"),
  });
  await expect(port.isAvailable()).resolves.toEqual({
    available: false, reason: "whisper-installation-unavailable",
  });
});
