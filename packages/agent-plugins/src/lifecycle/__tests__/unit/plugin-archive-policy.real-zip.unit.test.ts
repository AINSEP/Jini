/** Real archives exercise the injected yauzl reader and the portable plugin ZIP policy together. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { createRequire } from "node:module";
import { createPluginArchiveReader } from "@jini-ai/plugins/host/node/archive-reader";
import { MAX_PLUGIN_ARCHIVE_BYTES } from "@jini-ai/plugins/host/node";
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from "../../yauzl-archive-reader.js";
import { buildZipFixture } from "../fixtures/build-zip.js";

// Use the installed optional peer, rather than a scripted decoder, for hostile ZIP bytes.
const yauzl = createRequire(import.meta.url)("yauzl") as YauzlPort;
const readArchive = createPluginArchiveReader({
  createReader: ({ rejectSpecialUnixEntry }) => createYauzlAgentPluginArchiveReader({ yauzl }, { rejectSpecialUnixEntry }),
});
const unsafe = ({ message }: { message: string }, _optional = {}) => ({ name: "PluginInstallError", code: "PLUGIN_PACKAGE_UNSAFE", message });

/** Rewrites the "version made by" host byte of every central-directory record (yazl always writes Unix). */
function withHostByte({ zip, host }: { zip: Buffer; host: number }, _optional = {}): Buffer {
  const copy = Buffer.from(zip);
  for (let at = copy.indexOf("PK\x01\x02", 0, "latin1"); at !== -1; at = copy.indexOf("PK\x01\x02", at + 4, "latin1")) copy[at + 5] = host;
  return copy;
}

test("default reader returns a real archive's files and skips its directories", async () => {
  const zip = await buildZipFixture({ entries: [{ path: "dir/", content: "" }, { path: "dir/a.txt", content: "A", mode: 0o100644 }] });
  assert.deepEqual([...(await readArchive({ archive: zip })).entries()], [["dir/a.txt", Buffer.from("A")]]);
});

test("default reader refuses a Unix symlink before the shared reader classifies it", async () => {
  const zip = await buildZipFixture({ entries: [{ path: "link", content: "../outside", mode: 0o120777 }] });
  await assert.rejects(readArchive({ archive: zip }), unsafe({ message: "ZIP links and special entries are not allowed." }));
});

test("default reader refuses a Unix device entry", async () => {
  const zip = await buildZipFixture({ entries: [{ path: "device", content: "", mode: 0o020666 }] });
  await assert.rejects(readArchive({ archive: zip }), unsafe({ message: "ZIP links and special entries are not allowed." }));
});

test("default reader accepts a Unix entry with no file-type bits", async () => {
  const zip = await buildZipFixture({ entries: [{ path: "plain", content: "p", mode: 0o644 }] });
  assert.equal((await readArchive({ archive: zip })).get("plain")?.toString(), "p");
});

test("default reader ignores Unix mode bits on a non-Unix-authored entry", async () => {
  const zip = withHostByte({ zip: await buildZipFixture({ entries: [{ path: "link", content: "target", mode: 0o120777 }] }), host: 0 });
  assert.equal((await readArchive({ archive: zip })).get("link")?.toString(), "target");
});

test("default reader turns bytes that are not a ZIP into PLUGIN_ARCHIVE_INVALID", async () => {
  await assert.rejects(readArchive({ archive: Buffer.from("not a zip") }), { code: "PLUGIN_ARCHIVE_INVALID", message: "ZIP could not be read safely." });
});

for (const unsafe of ["../escape.txt", "/root/file.x", "C:/escape.xx", "\\\\host\\file.x", "dir/../evil.x"]) {
  test(`ZIP rejects path ${JSON.stringify(unsafe)}`, async () => {
    // yazl refuses hostile names: alter BOTH ZIP headers without changing byte lengths.
    const safe = "x".repeat(Buffer.byteLength(unsafe));
    const zip = await buildZipFixture({ entries: [{ path: safe, content: "escape" }] });
    const hostile = Buffer.from(zip.toString("latin1").split(safe).join(unsafe), "latin1");
    await assert.rejects(readArchive({ archive: hostile }));
  });
}

test("ZIP rejects a symlink, including a symlink with a directory-shaped name", async () => {
  const zip = await buildZipFixture({ entries: [{ path: "link", content: "../outside", mode: 0o120777 }] });
  await assert.rejects(readArchive({ archive: zip }), { code: "PLUGIN_PACKAGE_UNSAFE" });
  const directoryShape = Buffer.from(zip.toString("latin1").split("link").join("bad/"), "latin1");
  await assert.rejects(readArchive({ archive: directoryShape }), { code: "PLUGIN_PACKAGE_UNSAFE" });
});

test("ZIP rejects duplicates and case aliases", async () => {
  for (const second of ["same", "SAME"]) {
    const zip = await buildZipFixture({ entries: [{ path: "same", content: "one" }, { path: "next", content: "two" }] });
    const duplicate = Buffer.from(zip.toString("latin1").split("next").join(second), "latin1");
    await assert.rejects(readArchive({ archive: duplicate }), { code: "PLUGIN_PACKAGE_UNSAFE" });
  }
});

test("ZIP rejects case-aliased directories, files used as parents and special Unix files", async () => {
  for (const entries of [
    [{ path: "server/a", content: "a" }, { path: "SERVER/b", content: "b" }],
    [{ path: "parent", content: "file" }, { path: "parent/child", content: "child" }],
    [{ path: "parent/child", content: "child" }, { path: "parent", content: "file" }],
    [{ path: "device", content: "", mode: 0o020666 }],
  ]) await assert.rejects(readArchive({ archive: await buildZipFixture({ entries: entries }) }), { code: "PLUGIN_PACKAGE_UNSAFE" });
});

test("ZIP caps compressed bytes, entry count and real expanded bytes", async () => {
  await assert.rejects(readArchive({ archive: Buffer.alloc(MAX_PLUGIN_ARCHIVE_BYTES + 1) }), { code: "PLUGIN_PACKAGE_TOO_LARGE" });
  const bomb = await buildZipFixture({ entries: [{ path: "bomb", content: Buffer.alloc(16 * 1024 * 1024 + 1) }] });
  await assert.rejects(readArchive({ archive: bomb }), { code: "PLUGIN_PACKAGE_TOO_LARGE" });
  const many = await buildZipFixture({ entries: Array.from({ length: 4097 }, (_, i) => ({ path: `d${i}/`, content: "" })) });
  await assert.rejects(readArchive({ archive: many }), { code: "PLUGIN_PACKAGE_TOO_LARGE" });
  const total = await buildZipFixture({ entries: Array.from({ length: 5 }, (_, i) => ({ path: `file${i}`, content: Buffer.alloc(16 * 1024 * 1024) })) });
  await assert.rejects(readArchive({ archive: total }), { code: "PLUGIN_PACKAGE_TOO_LARGE" });
  const reader = { async *entries() { for (let i = 0; i < 5; i++) yield { kind: "file" as const, entryPath: `f${i}`, declaredSize: 0, async *openReadStream() { yield Buffer.alloc(16 * 1024 * 1024); } }; } };
  await assert.rejects(readArchive({ archive: Buffer.alloc(0) }, { reader }), { code: "PLUGIN_PACKAGE_TOO_LARGE" });
  const growing = { async *entries() { yield { kind: "file" as const, entryPath: "growing", declaredSize: 0, async *openReadStream() { yield Buffer.alloc(16 * 1024 * 1024); yield Buffer.alloc(1); } }; } };
  await assert.rejects(readArchive({ archive: Buffer.alloc(0) }, { reader: growing }), { code: "PLUGIN_PACKAGE_TOO_LARGE" });
});

