import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { createChildEntries, ChildEntriesRequired } from "../src/supervision/child-entries.js";
import type { createChildExitSignal, ChildExitSignal } from "../src/supervision/child-exit-signal.js";

interface Factories {
  createChildEntries: typeof createChildEntries;
  createChildExitSignal: typeof createChildExitSignal;
}
interface PublicExports {
  createChildEntries?: typeof createChildEntries;
  createChildExitSignal?: typeof createChildExitSignal;
}
interface ArtifactOptions {
  loadModule?: (input: { file: string }) => Promise<PublicExports>;
}
type Entry = { server: ChildExitSignal };
type Report = Parameters<ChildEntriesRequired<Entry>["onUnexpectedExit"]>[0];

function scenario({ createChildEntries, createChildExitSignal }: Factories) {
  const child = new EventEmitter();
  const entry = { server: createChildExitSignal({ child }) };
  const reports: Report[] = [];
  const entries = createChildEntries<Entry>({ onUnexpectedExit: (report) => { reports.push(report); } });
  return { child, entry, reports, entries };
}

function verifyLiveExit(factories: Factories) {
  const { child, entry, reports, entries } = scenario(factories);
  const other = scenario(factories).entry;
  entries.set("site", entry);
  entries.set("other", other);
  child.emit("exit", 7, null);
  assert.equal(entries.has("site"), false, "L1: an exited child must leave the live registry");
  assert.equal(entries.get("other"), other, "L1: another site's child must remain live");
  assert.equal(entries.size, 1, "L1: only the independent site must remain in the registry");
  assert.deepEqual([...entries.values()], [other], "L1: live iteration must exclude the exited child");
  assert.deepEqual(entries.lastExitOf({ key: "site" }), { code: 7, signal: null }, "L1: the stored crash reason must match the exit");
  assert.deepEqual(reports, [{ key: "site", entry, exit: { code: 7, signal: null } }], "L1: crash cleanup needs the exact key, entry and outcome");
  assert.equal(reports[0]?.entry, entry, "L1: cleanup must receive the original entry identity");
  child.emit("exit", 9, null);
  assert.equal(reports.length, 1, "L1: a crash must be reported exactly once");
  return "live-exit-and-site-isolation";
}

function verifyReplay(factories: Factories) {
  const { child, entry, reports, entries } = scenario(factories);
  child.emit("exit", null, "SIGKILL");
  // No await: the native handle promises replay before registry.set returns.
  entries.set("site", entry);
  assert.equal(entries.has("site"), false, "L1: an exit before registration must replay during set");
  assert.deepEqual(reports, [{ key: "site", entry, exit: { code: null, signal: "SIGKILL" } }], "L1: synchronous replay must report the original signal");
  assert.deepEqual(entries.lastExitOf({ key: "site" }), { code: null, signal: "SIGKILL" }, "L1: replay must retain the crash reason");
  return "synchronous-replay";
}

function verifyDeliberateStop(factories: Factories) {
  const { child, entry, reports, entries } = scenario(factories);
  entries.set("site", entry);
  assert.equal(entries.delete("site"), true, "L1: deliberate stop must remove its live entry");
  child.emit("exit", 0, null);
  assert.equal(entries.size, 0, "L1: deliberately stopped entries must stay absent");
  assert.deepEqual(reports, [], "L1: a deliberately stopped child must not be reported as a crash");
  assert.equal(entries.lastExitOf({ key: "site" }), null, "L1: deliberate stop must leave no crash reason");
  return "deliberate-stop";
}

function verifyReplacement(factories: Factories) {
  const { child, entry, reports, entries } = scenario(factories);
  const replacement = scenario(factories);
  entries.set("site", entry);
  entries.set("site", replacement.entry);
  child.emit("exit", 1, null);
  assert.equal(entries.get("site"), replacement.entry, "L1: a previous child must not evict its replacement");
  assert.deepEqual<Report[]>(reports, [], "L1: a replaced child's late exit must not trigger crash cleanup");
  replacement.child.emit("exit", 2, null);
  assert.equal(entries.has("site"), false, "L1: a replacement's own exit must remove its entry");
  assert.deepEqual(reports, [{ key: "site", entry: replacement.entry, exit: { code: 2, signal: null } }], "L1: replacement cleanup must report its own exit");
  assert.equal(reports[0]?.entry, replacement.entry, "L1: replacement cleanup must preserve entry identity");
  const restarted = scenario(factories);
  entries.set("site", restarted.entry);
  assert.equal(entries.get("site"), restarted.entry, "L1: Start must be able to register a fresh handle");
  assert.equal(entries.lastExitOf({ key: "site" }), null, "L1: restart must clear the old crash reason");
  restarted.child.emit("exit", 3, null);
  assert.equal(entries.has("site"), false, "L1: a restarted child must still be observed");
  assert.deepEqual(reports, [
    { key: "site", entry: replacement.entry, exit: { code: 2, signal: null } },
    { key: "site", entry: restarted.entry, exit: { code: 3, signal: null } },
  ], "L1: restart must retain both independent crash reports");
  return "replacement-and-restart";
}

/** Exercise the real registry/exit-signal seam without a server, credentials or timing races. */
export function verifyL1Lifecycle(factories: Factories) {
  return {
    schemaVersion: 1, scope: "sidecar-package-contract",
    checks: [verifyLiveExit(factories), verifyReplay(factories), verifyDeliberateStop(factories), verifyReplacement(factories)],
  };
}

function containedArtifact({ consumerRoot, name, file }: { consumerRoot: string; name: string; file: string }) {
  let resolved: string;
  try { resolved = realpathSync(file); }
  catch { throw new Error(`L1: cannot read the ${name} artifact in the consumer directory`); }
  const relative = path.relative(consumerRoot, resolved);
  // A workspace symlink or parent fallback would prove the checkout, not the shipped consumer.
  assert.ok(relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    `L1: ${name} resolved outside the consumer directory`);
  return resolved;
}

function resolveArtifact({ consumerRoot, name, specifier }: { consumerRoot: string; name: string; specifier: string }) {
  const require = createRequire(path.join(consumerRoot, "__l1_probe__.cjs"));
  let file: string;
  try { file = require.resolve(specifier); }
  catch { throw new Error(`L1: cannot resolve the ${name} public export in the consumer directory`); }
  return containedArtifact({ consumerRoot, name, file });
}

export function resolveL1Artifacts({ consumerRoot }: { consumerRoot: string }) {
  let root: string;
  try { root = realpathSync(consumerRoot); }
  catch { throw new Error("L1: the consumer directory does not exist or cannot be read"); }
  const supervisor = resolveArtifact({ consumerRoot: root, name: "supervisor", specifier: "@jini-ai/sidecar/supervisor" });
  const node = resolveArtifact({ consumerRoot: root, name: "node", specifier: "@jini-ai/sidecar/supervisor/node" });
  // These sibling modules hold L1's actual code; entrypoint hashes alone miss a re-exported fix.
  const registry = containedArtifact({ consumerRoot: root, name: "registry", file: path.join(path.dirname(supervisor), "child-entries.js") });
  const exitSignal = containedArtifact({ consumerRoot: root, name: "exitSignal", file: path.join(path.dirname(node), "child-exit-signal.js") });
  return { supervisor, node, registry, exitSignal };
}

/** Load public artifact exports, never source imports; retain fingerprints with the cloud evidence. */
export async function verifyL1Artifacts({ consumerRoot }: { consumerRoot: string }, options: ArtifactOptions = {}) {
  const artifacts = resolveL1Artifacts({ consumerRoot });
  const loadModule = options.loadModule ?? (({ file }: { file: string }) => import(pathToFileURL(file).href));
  const supervisor = await loadModule({ file: artifacts.supervisor });
  const node = await loadModule({ file: artifacts.node });
  assert.ok(typeof supervisor.createChildEntries === "function", "L1: the supervisor artifact lacks createChildEntries");
  assert.ok(typeof node.createChildExitSignal === "function", "L1: the Node artifact lacks createChildExitSignal");
  const proof = verifyL1Lifecycle({
    createChildEntries: supervisor.createChildEntries,
    createChildExitSignal: node.createChildExitSignal,
  });
  const sha256 = ({ file }: { file: string }) => createHash("sha256").update(readFileSync(file)).digest("hex");
  return { ...proof, artifacts: {
    supervisor: sha256({ file: artifacts.supervisor }), node: sha256({ file: artifacts.node }),
    registry: sha256({ file: artifacts.registry }), exitSignal: sha256({ file: artifacts.exitSignal }),
  } };
}

/** Keep the check name, but never echo dependency errors containing local paths or stack traces. */
export function formatL1Failure({ error }: { error: unknown }) {
  if (error instanceof Error && error.message.startsWith("L1:")) return error.message.split("\n")[0]!;
  const codes = ["ERR_MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_UNKNOWN_FILE_EXTENSION", "EACCES", "ENOENT"];
  const code = error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code)
    ? error.code : "unclassified";
  return `L1: consumer artifact loading or lifecycle verification failed (${code}); run the targeted L1 tests for assertion details.`;
}
