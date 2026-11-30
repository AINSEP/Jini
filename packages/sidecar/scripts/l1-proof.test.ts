import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { createChildEntries } from "../src/supervision/child-entries.js";
import { createChildExitSignal } from "../src/supervision/child-exit-signal.js";
import { formatL1Failure, resolveL1Artifacts, verifyL1Artifacts, verifyL1Lifecycle } from "./l1-proof.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function scratch() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "sidecar-l1-")));
  roots.push(root);
  return root;
}

function artifactFixture({ root }: { root: string }) {
  const packageDir = path.join(root, "node_modules/@jini-ai/sidecar");
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(path.join(packageDir, "package.json"), JSON.stringify({
    name: "@jini-ai/sidecar", type: "module", exports: {
      "./supervisor": "./supervisor.js", "./supervisor/node": "./node.js",
    },
  }));
  // Empty modules exercise resolution and missing exports. Lifecycle checks use the real factories.
  writeFileSync(path.join(packageDir, "supervisor.js"), "");
  writeFileSync(path.join(packageDir, "node.js"), "");
  writeFileSync(path.join(packageDir, "child-entries.js"), "registry artifact");
  writeFileSync(path.join(packageDir, "child-exit-signal.js"), "signal artifact");
  return packageDir;
}

test("L1 proof checks crashes, synchronous replay, deliberate stops, replacement and restart", () => {
  expect(verifyL1Lifecycle({ createChildEntries, createChildExitSignal })).toEqual({
    schemaVersion: 1, scope: "sidecar-package-contract",
    checks: ["live-exit-and-site-isolation", "synchronous-replay", "deliberate-stop", "replacement-and-restart"],
  });
});

test("L1 proof refuses a subscription that silently loses exit notifications", () => {
  expect(() => verifyL1Lifecycle({ createChildEntries,
    createChildExitSignal: () => ({ onExit() {} }),
  })).toThrow("L1: an exited child must leave the live registry");
});

test("L1 proof refuses future-only signals that miss the registration window", () => {
  expect(() => verifyL1Lifecycle({ createChildEntries,
    createChildExitSignal: ({ child }) => ({
      onExit({ listener }) { child.once("exit", (code, signal) => listener({ code, signal })); },
    }),
  })).toThrow("L1: an exit before registration must replay during set");
});

test("L1 proof detects the original bare-listener mismatch using the real signal", () => {
  expect(() => verifyL1Lifecycle({ createChildEntries,
    createChildExitSignal: ({ child }) => {
      const signal = createChildExitSignal({ child });
      return {
        // Negative control: reproduce only the historical call shape at the boundary.
        onExit({ listener }) { Reflect.apply(signal.onExit, signal, [listener]); },
      };
    },
  })).toThrow(TypeError);
});

test("artifact resolution uses both public exports from the requested consumer", () => {
  const root = scratch();
  const packageDir = artifactFixture({ root });
  expect(resolveL1Artifacts({ consumerRoot: root })).toEqual({
    supervisor: path.join(packageDir, "supervisor.js"), node: path.join(packageDir, "node.js"),
    registry: path.join(packageDir, "child-entries.js"), exitSignal: path.join(packageDir, "child-exit-signal.js"),
  });
});

test("artifact resolution accepts a consumer root that is itself a filesystem alias", () => {
  const root = scratch();
  const packageDir = artifactFixture({ root });
  const alias = path.join(scratch(), "consumer");
  symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
  expect(resolveL1Artifacts({ consumerRoot: alias }).supervisor).toBe(path.join(packageDir, "supervisor.js"));
});

test("artifact resolution refuses a workspace symlink outside the consumer", () => {
  const root = scratch();
  const packageDir = artifactFixture({ root: scratch() });
  const scope = path.join(root, "node_modules/@jini-ai");
  mkdirSync(scope, { recursive: true });
  symlinkSync(packageDir, path.join(scope, "sidecar"), process.platform === "win32" ? "junction" : "dir");
  expect(() => resolveL1Artifacts({ consumerRoot: root })).toThrow("L1: supervisor resolved outside the consumer directory");
});

test("artifact resolution refuses parent-directory fallback instead of proving the wrong install", () => {
  const parent = scratch();
  artifactFixture({ root: parent });
  const root = path.join(parent, "consumer");
  mkdirSync(root);
  expect(() => resolveL1Artifacts({ consumerRoot: root })).toThrow("L1: supervisor resolved outside the consumer directory");
});

test("artifact resolution fails when the consumer does not ship the Node public export", () => {
  const root = scratch();
  const packageDir = artifactFixture({ root });
  writeFileSync(path.join(packageDir, "package.json"), JSON.stringify({
    name: "@jini-ai/sidecar", exports: { "./supervisor": "./supervisor.js" },
  }));
  expect(() => resolveL1Artifacts({ consumerRoot: root })).toThrow("L1: cannot resolve the node public export in the consumer directory");
});

test("artifact proof refuses a public export that omits the registry factory", async () => {
  const root = scratch();
  artifactFixture({ root });
  await expect(verifyL1Artifacts({ consumerRoot: root })).rejects.toThrow("L1: the supervisor artifact lacks createChildEntries");
});

test("artifact proof refuses a public export that omits the real exit signal factory", async () => {
  const root = scratch();
  const packageDir = artifactFixture({ root });
  writeFileSync(path.join(packageDir, "supervisor.js"), "export function createChildEntries() {}\n");
  await expect(verifyL1Artifacts({ consumerRoot: root })).rejects.toThrow("L1: the Node artifact lacks createChildExitSignal");
});

test("artifact proof loads both resolved exports and fingerprints the implementations it checked", async () => {
  const root = scratch();
  const packageDir = artifactFixture({ root });
  const loaded: string[] = [];
  const loadModule = async ({ file }: { file: string }) => {
    loaded.push(file);
    return { createChildEntries, createChildExitSignal };
  };
  const first = await verifyL1Artifacts({ consumerRoot: root }, { loadModule });
  expect(loaded).toEqual([path.join(packageDir, "supervisor.js"), path.join(packageDir, "node.js")]);
  expect(first.scope).toBe("sidecar-package-contract");
  expect(first.checks).toEqual(verifyL1Lifecycle({ createChildEntries, createChildExitSignal }).checks);
  expect(first.artifacts.supervisor).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  expect(first.artifacts.node).toBe(first.artifacts.supervisor);
  writeFileSync(path.join(packageDir, "child-entries.js"), "different registry artifact");
  const second = await verifyL1Artifacts({ consumerRoot: root }, { loadModule });
  expect(second.artifacts.registry).not.toBe(first.artifacts.registry);
  expect(second.artifacts.exitSignal).toBe(first.artifacts.exitSignal);
  expect(second.artifacts.supervisor).toBe(first.artifacts.supervisor);
});

test("artifact resolution refuses a registry implementation symlink outside the consumer", () => {
  const root = scratch();
  const packageDir = artifactFixture({ root });
  const outside = path.join(scratch(), "outside.js");
  writeFileSync(outside, "");
  rmSync(path.join(packageDir, "child-entries.js"));
  symlinkSync(outside, path.join(packageDir, "child-entries.js"));
  expect(() => resolveL1Artifacts({ consumerRoot: root })).toThrow("L1: registry resolved outside the consumer directory");
});

test("proof diagnostics retain a failed check but redact dependency paths and stacks", () => {
  expect(formatL1Failure({ error: new Error("L1: supervisor resolved outside the consumer directory\nprivate stack") }))
    .toBe("L1: supervisor resolved outside the consumer directory");
  expect(formatL1Failure({ error: Object.assign(new Error("secret path"), { code: "ERR_MODULE_NOT_FOUND" }) }))
    .toBe("L1: consumer artifact loading or lifecycle verification failed (ERR_MODULE_NOT_FOUND); run the targeted L1 tests for assertion details.");
  expect(formatL1Failure({ error: "secret path" }))
    .toBe("L1: consumer artifact loading or lifecycle verification failed (unclassified); run the targeted L1 tests for assertion details.");
});
