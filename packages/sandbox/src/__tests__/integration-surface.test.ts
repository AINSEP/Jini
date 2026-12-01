import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("worker entries declare matching runtime and type resolution metadata", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  expect(manifest.jini.entries).toEqual({ "./node-worker": "node", "./node-worker/per-call-runner": "node" });
  for (const section of ["dependencies", "devDependencies", "peerDependencies", "peerDependenciesMeta"]) {
    expect(manifest[section]?.["@e2b/code-interpreter"]).toBeUndefined();
  }
  expect(manifest.jini.optionalPeers?.["@e2b/code-interpreter"]).toBeUndefined();
  expect(Object.keys(manifest.exports).sort()).toEqual(Object.keys(manifest.jini.entries).sort());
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
});
