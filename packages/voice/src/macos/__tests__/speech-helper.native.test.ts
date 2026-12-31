import { test, onTestFinished, type TestContext } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const source = fileURLToPath(new URL("../speech-helper.swift", import.meta.url));

/** A scratch directory and a compiler into it, or `undefined` when this Mac has no usable swiftc. */
function swiftWorkspace(context: TestContext) {
  const toolchain = spawnSync("swiftc", ["--version"], { encoding: "utf8", timeout: 10000 });
  // This probes the host toolchain, before our source or helper runs. A missing or unresponsive
  // compiler cannot validate the native contract; compilation/helper failures below still fail.
  if (toolchain.error && "code" in toolchain.error &&
    (toolchain.error.code === "ENOENT" || toolchain.error.code === "ETIMEDOUT")) { context.skip(); return undefined; }
  assert.ifError(toolchain.error);
  assert.equal(toolchain.status, 0, toolchain.stderr);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "speech-contract-"));
  onTestFinished(() => fs.rmSync(directory, { recursive: true, force: true }));
  const binary = path.join(directory, "helper");
  const compile = (input: string) => {
    const compiled = spawnSync("swiftc", ["-module-cache-path", path.join(directory, "cache"), input, "-o", binary], { encoding: "utf8", timeout: 30000 });
    assert.equal(compiled.status, 0, compiled.stderr);
  };
  return { directory, binary, compile };
}

test.skipIf(process.platform !== "darwin")("native helper emits the availability JSON contract without prompting", (context) => {
  const workspace = swiftWorkspace(context);
  if (!workspace) return;
  const { binary, compile } = workspace;
  compile(source);
  const checked = spawnSync(binary, ["check", "en-US"], { encoding: "utf8", timeout: 20000 });
  assert.equal(checked.status, 0, checked.stderr);
  const payload = JSON.parse(checked.stdout);
  assert.deepEqual(Object.keys(payload).sort(), ["available", "reason"]);
  assert.equal(typeof payload.available, "boolean");
  if (payload.available) assert.equal(payload.reason, null);
  else assert.equal(typeof payload.reason, "string");
}, 60000);

// Only the joining is covered: the recognizer itself needs speech permission and on-device assets.
// The calls are the order it delivers on macOS 13 for speech with pauses and silence at the end.
test.skipIf(process.platform !== "darwin")("native helper keeps the words said before each pause", (context) => {
  const workspace = swiftWorkspace(context);
  if (!workspace) return;
  const { directory, binary, compile } = workspace;
  const transcript = /^struct Transcript \{[\s\S]*?^\}$/m.exec(fs.readFileSync(source, "utf8"));
  assert.ok(transcript, "speech-helper.swift no longer declares struct Transcript");
  const driver = path.join(directory, "driver.swift");
  fs.writeFileSync(driver, `${transcript[0]}
var transcript = Transcript()
func add(_ words: String, _ closes: Bool) {
    transcript.add(words, closesStretch: closes)
    print("\\(transcript.hasClosedStretch) [\\(transcript.text)]")
}
add("", false)
add("one", false)
add("one apple", true)
add("two", false)
add("two pears", true)
add("three", false)
add("", false)
add("", true)
`);
  compile(driver);
  const run = spawnSync(binary, [], { encoding: "utf8", timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trimEnd().split("\n"), [
    "false []",
    "false [one]",
    "true [one apple]",
    "true [one apple two]",
    "true [one apple two pears]",
    "true [one apple two pears three]",
    "true [one apple two pears three]",
    "true [one apple two pears three]",
  ]);
}, 60000);

test.skipIf(process.platform !== "darwin")("native helper waits longer for a longer recording, within bounds", (context) => {
  const workspace = swiftWorkspace(context);
  if (!workspace) return;
  const { directory, binary, compile } = workspace;
  const rule = /^func recognitionTimeoutSeconds[\s\S]*?^\}$/m.exec(fs.readFileSync(source, "utf8"));
  assert.ok(rule, "speech-helper.swift no longer declares recognitionTimeoutSeconds");
  const driver = path.join(directory, "driver.swift");
  fs.writeFileSync(driver, `import Foundation
${rule[0]}
for seconds in [0.0, 60.0, 3600.0] { print(Int(recognitionTimeoutSeconds(audioSeconds: seconds))) }
`);
  compile(driver);
  const run = spawnSync(binary, [], { encoding: "utf8", timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trimEnd().split("\n"), ["30", "90", "300"]);
}, 60000);
