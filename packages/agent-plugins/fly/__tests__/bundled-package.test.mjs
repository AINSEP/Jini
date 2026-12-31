import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';

// Moved from the CMS host (content/agent-plugins/fly), where the package pins packed through the CMS host's
// lifecycle wrapper; those, the credential-card, deploy-ops registry and installed-plugin cases
// need the host and stay with the CMS host's overlay tests. These pin the portable payload itself.
const root = path.resolve(import.meta.dirname, "..");

/** Every file this plugin ships, as forward-slash paths relative to the plugin root. */
async function shippedFiles() {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join("/"))
    .filter((file) => !file.split("/").includes("__tests__")).sort();
}

const readJson = async (file) => JSON.parse(await readFile(path.join(root, file), "utf8"));

test("fly ships exactly its portable payload and none of the host's files", async () => {
  assert.deepEqual(await shippedFiles(), [
    "deploy-configs/fly.mjs", "deploy-ops/fly.mjs", "jini-credential-schemes.json", "jini-deploy-configs.json", "jini-deploy-ops.json",
    "mcp.json", "plugin.json", "scripts/render-deploy-workflow.mjs",
    "skills/fly/SKILL.md", "skills/fly/references/fly-deploy.template.yml", "skills/fly/references/fly.template.toml",
  ]);
});

test("fly keeps its publisher id, contributions and frozen contribution file names", async () => {
  const manifest = await readJson("plugin.json");
  assert.equal(manifest.name, "fly");
  assert.equal(manifest.extensions.jini.id, "jini/fly");
  assert.deepEqual(manifest.extensions.jini.provides, ["deploy-ops:fly", "deploy-config:fly", "credential-scheme:fly-io"]);
  const configs = await readJson("jini-deploy-configs.json");
  const ops = await readJson("jini-deploy-ops.json");
  const files = await shippedFiles();
  for (const entry of [...configs.generators, ...ops.platforms]) assert.ok(files.includes(entry.module), entry.module);
});

test("fly's skill and shared files name no host: host text arrives through the host's overlay", async () => {
  for (const file of (await shippedFiles()).filter((name) => /\.(md|toml|yml|mjs)$/.test(name))) {
    const text = await readFile(path.join(root, file), "utf8");
    assertNoConsumerNames(text, file);
    assert.doesNotMatch(text, /\/workspace\//, file);
    assert.doesNotMatch(text, /fly-server\.md/, file);
    assert.doesNotMatch(text, /fly-build\.sh/, file);
  }
});
