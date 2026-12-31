import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';

// The payload this plugin ships after its move from the CMS host into Jini (2026-11-02). The folder walk
// below is what the assembler copies (tests excluded); the packed archive is covered by Jini's
// standalone-agent-plugin integration test.
const root = path.resolve(import.meta.dirname, "..");
const PLUGIN_ID = "s3-compatible";

/** Every file this plugin ships, as forward-slash paths relative to the plugin root. */
async function shippedFiles() {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join("/"))
    .filter(file => !file.split("/").includes("__tests__") && path.basename(file) !== ".DS_Store").sort();
}

const readJson = async file => JSON.parse(await readFile(path.join(root, file), "utf8"));

test("S3-compatible ships exactly its payload, and every module its host contribution files name is in it", async () => {
  const files = await shippedFiles();
  assert.deepEqual(files, ["NOTES.md", "jini-deploy-targets.json", "jini-object-stores.json", "mcp.json", "object-stores/s3-compatible.mjs", "plugin.json", "skills/s3-compatible/SKILL.md", "targets/s3-compatible.mjs"]);
  for (const file of files.filter(name => /^jini-.*\.json$/.test(name))) {
    const contribution = await readJson(file);
    for (const entry of [...(contribution.targets ?? []), ...(contribution.providers ?? [])]) {
      assert.ok(files.includes(entry.module), `${file} names ${entry.module}`);
    }
  }
});

test("S3-compatible keeps its publisher id and deploy-target capability (no id rewrite on the move)", async () => {
  const manifest = await readJson("plugin.json");
  assert.equal(manifest.name, PLUGIN_ID);
  assert.equal(manifest.extensions.jini.id, `jini/${PLUGIN_ID}`);
  assert.ok(manifest.extensions.jini.provides.includes(`deploy-target:${PLUGIN_ID}`));
});

test("S3-compatible's shipped prose is host-neutral; quoted identifiers and messages stay as they are", async () => {
  const manifest = await readJson("plugin.json");
  assertNoConsumerNames(manifest.description);
  for (const file of (await shippedFiles()).filter(name => name.endsWith(".md"))) {
    const prose = (await readFile(path.join(root, file), "utf8")).replace(/`[^`\n]*`/g, "");
    assertNoConsumerNames(prose, file);
  }
});

test("media-key help uses a neutral example without changing the field", async () => {
  const contribution = await readJson("jini-deploy-targets.json");
  const fields = contribution.targets.flatMap(target => target.credential.fields);
  const field = fields.find(field => field.name === "mediaKeyPrefix");
  assert.ok(field);
  assert.equal(field.name, "mediaKeyPrefix");
  assert.equal(field.help, "Optional folder-like prefix for media objects in the media bucket, e.g. site-media/. Blank stores them at ws/… directly.");
});
