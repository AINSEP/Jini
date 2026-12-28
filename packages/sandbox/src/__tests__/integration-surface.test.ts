import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("driver-neutral core and isolated adapters declare matching runtime entries", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  expect(manifest.jini.entries).toEqual({ "./core": "universal", "./browser-worker": "browser", "./e2b": "node", "./node-worker": "node", "./node-worker/per-call-runner": "node", "./tool-script": "node" });
  expect(manifest.dependencies?.["@e2b/code-interpreter"]).toBeUndefined();
  expect(manifest.peerDependencies["@e2b/code-interpreter"]).toBe("^2.0.0");
  expect(manifest.devDependencies["@e2b/code-interpreter"]).toBe("^2.0.0");
  expect(manifest.peerDependenciesMeta["@e2b/code-interpreter"]).toEqual({ optional: true });
  expect(manifest.jini.optionalPeers["@e2b/code-interpreter"]).toBe("opt-in: e2b sandboxes; import @jini-ai/sandbox/e2b — E2B sandboxes could not load @e2b/code-interpreter. Install @e2b/code-interpreter to enable this feature, or check its installed version and native binaries.");
  expect(manifest.jini.neutralEntries).toEqual(["src/core"]);
  expect(Object.keys(manifest.exports).sort()).toEqual(Object.keys(manifest.jini.entries).sort());
  expect(manifest.exports["./browser-worker"]).toEqual({
    import: { types: "./dist/browser-worker/index.d.ts", default: "./dist/browser-worker/index.js" },
    require: { types: "./dist/cjs/browser-worker/index.d.ts", default: "./dist/cjs/browser-worker/index.js" },
  });
  expect(manifest.typesVersions["*"]["browser-worker"]).toEqual(["./dist/browser-worker/index.d.ts"]);
  expect(manifest.exports["./node-worker"]).toEqual({
    import: { types: "./dist/node-worker.d.ts", default: "./dist/node-worker.js" },
    require: { types: "./dist/cjs/node-worker.d.ts", default: "./dist/cjs/node-worker.js" },
  });
  expect(manifest.typesVersions["*"]["node-worker"]).toEqual(["./dist/node-worker.d.ts"]);
  expect(manifest.exports["./node-worker/per-call-runner"]).toEqual({
    import: { types: "./dist/node-worker/per-call-runner.d.ts", default: "./dist/node-worker/per-call-runner.js" },
    require: { types: "./dist/cjs/node-worker/per-call-runner.d.ts", default: "./dist/cjs/node-worker/per-call-runner.js" },
  });
  expect(manifest.typesVersions["*"]["node-worker/per-call-runner"]).toEqual(["./dist/node-worker/per-call-runner.d.ts"]);
  expect(manifest.exports["./tool-script"]).toEqual({
    import: { types: "./dist/tool-script.d.ts", default: "./dist/tool-script.js" },
    require: { types: "./dist/cjs/tool-script.d.ts", default: "./dist/cjs/tool-script.js" },
  });
  expect(manifest.typesVersions["*"]["tool-script"]).toEqual(["./dist/tool-script.d.ts"]);
});
