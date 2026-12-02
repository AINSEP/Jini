/** Portable bounded archive policy, moved from the host with its adversarial cases. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { PluginInstallError } from "../../node/install.js";
import { MAX_PLUGIN_ARCHIVE_BYTES } from "../../node/archive-policy.js";
import { createPluginArchiveReader } from "../../node/archive-reader.js";
import type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

const readArchive = createPluginArchiveReader({ createReader: () => ({ async *entries() {} }) });
const MiB = 1024 * 1024;
const EMPTY = new Uint8Array(0);

function file({ entryPath, chunks = [], declaredSize }: { entryPath: string; chunks?: readonly Uint8Array[]; declaredSize?: number }, _optional = {}): AgentPluginArchiveEntry {
  return { kind: "file", entryPath, declaredSize, async *openReadStream() { yield* chunks; } };
}
function dir({ entryPath }: { entryPath: string }, _optional = {}): AgentPluginArchiveEntry { return { kind: "directory", entryPath }; }
function reader({ entries }: { entries: readonly AgentPluginArchiveEntry[] }, _optional = {}): AgentPluginArchiveReaderPort {
  return { async *entries() { yield* entries; } };
}
function read({ entries }: { entries: readonly AgentPluginArchiveEntry[] }, _optional = {}) {
  return readArchive({ archive: EMPTY }, { reader: reader({ entries: entries }) });
}
const unsafe = ({ message }: { message: string }, _optional = {}) => ({ name: "PluginInstallError", code: "PLUGIN_PACKAGE_UNSAFE", message });
const tooLarge = ({ message }: { message: string }, _optional = {}) => ({ name: "PluginInstallError", code: "PLUGIN_PACKAGE_TOO_LARGE", message });
const SIZE = "ZIP exceeds the file or expanded size limit.";
const OUTSIDE = "ZIP paths must stay inside the package.";

test("constructs the injected reader once and forwards the caller's archive on every read", async () => {
  const calls: Uint8Array[] = [];
  let constructions = 0;
  const readArchive = createPluginArchiveReader({ createReader: () => {
    constructions += 1;
    return { async *entries({ archive }) { calls.push(archive); yield file({ entryPath: "a", chunks: [archive] }); } };
  } });
  const archive = Buffer.from("payload");
  assert.equal((await readArchive({ archive })).get("a")?.toString(), "payload");
  await readArchive({ archive: EMPTY });
  assert.equal(constructions, 1);
  assert.deepEqual(calls, [archive, EMPTY]);
});

test("supplies a special-entry refusal with redacted details and preserves its error identity", async () => {
  let refusal: unknown;
  const readArchive = createPluginArchiveReader({ createReader: ({ rejectSpecialUnixEntry }) => ({
    async *entries() {
      try { rejectSpecialUnixEntry(); } catch (error) { refusal = error; throw error; }
    },
  }) });
  await assert.rejects(readArchive({ archive: EMPTY }), (error: unknown) => {
    assert.equal(error, refusal);
    assert.ok(error instanceof PluginInstallError);
    assert.equal(error.code, "PLUGIN_PACKAGE_UNSAFE");
    assert.equal(error.message, "ZIP links and special entries are not allowed.");
    return true;
  });
});

test("an injected per-call reader replaces the default while keeping the bounded policy", async () => {
  let defaultCalls = 0;
  const readArchive = createPluginArchiveReader({ createReader: () => ({
    async *entries() { defaultCalls += 1; throw new Error("default must not open"); },
  }) });
  assert.equal((await readArchive({ archive: EMPTY }, { reader: reader({ entries: [file({ entryPath: "ok" })] }) })).size, 1);
  await assert.rejects(readArchive({ archive: EMPTY }, { reader: reader({ entries: [file({ entryPath: "../bad" })] }) }), unsafe({ message: OUTSIDE }));
  assert.equal(defaultCalls, 0);
});

test("archive one byte over the upload limit is refused before reading", async () => {
  await assert.rejects(readArchive({ archive: new Uint8Array(MAX_PLUGIN_ARCHIVE_BYTES + 1) }, { reader: reader({ entries: [] }) }), tooLarge({ message: "ZIP exceeds the 32 MiB upload limit." }));
});

test("archive exactly at the upload limit is read", async () => {
  assert.equal((await readArchive({ archive: new Uint8Array(MAX_PLUGIN_ARCHIVE_BYTES) }, { reader: reader({ entries: [] }) })).size, 0);
});

test("4096 entries are accepted", async () => {
  assert.equal((await read({ entries: Array.from({ length: 4096 }, (_, i) => dir({ entryPath: `d${i}/` })) })).size, 0);
});

test("the 4097th entry is refused", async () => {
  await assert.rejects(read({ entries: Array.from({ length: 4097 }, (_, i) => dir({ entryPath: `d${i}/` })) }), tooLarge({ message: "ZIP has too many entries." }));
});

for (const kind of ["symlink", "hardlink", "device", "fifo"] as const) {
  test(`a ${kind} entry is refused`, async () => {
    await assert.rejects(read({ entries: [{ kind, entryPath: "link" }] }), unsafe({ message: "ZIP links are not allowed." }));
  });
}

for (const [label, entry] of [
  ["an empty file path", file({ entryPath: "" })],
  ["a root directory", dir({ entryPath: "/" })],
  ["a NUL byte", file({ entryPath: "a\0b" })],
  ["an absolute path", file({ entryPath: "/etc/passwd" })],
  ["a drive letter", file({ entryPath: "C:x" })],
  ["an empty segment", file({ entryPath: "a//b" })],
  ["a file with a trailing slash", file({ entryPath: "a/" })],
  ["a dot segment", file({ entryPath: "a/./b" })],
  ["a dot-dot segment", file({ entryPath: "a/../b" })],
  ["a backslash dot-dot segment", file({ entryPath: "a\\..\\b" })],
  ["a colon inside a segment", file({ entryPath: "a/b:c" })],
] as const) {
  test(`${label} is refused as outside the package`, async () => {
    await assert.rejects(read({ entries: [entry] }), unsafe({ message: OUTSIDE }));
  });
}

test("backslashes become slashes and directories are not returned as files", async () => {
  const files = await read({ entries: [dir({ entryPath: "dir\\" }), file({ entryPath: "dir\\file", chunks: [Buffer.from("x")] })] });
  assert.deepEqual([...files.entries()], [["dir/file", Buffer.from("x")]]);
});

test("an exact duplicate path is refused", async () => {
  await assert.rejects(read({ entries: [file({ entryPath: "same" }), file({ entryPath: "same" })] }), unsafe({ message: "ZIP has duplicate paths." }));
});

test("a directory listed twice is refused as a duplicate", async () => {
  await assert.rejects(read({ entries: [dir({ entryPath: "d/" }), dir({ entryPath: "d" })] }), unsafe({ message: "ZIP has duplicate paths." }));
});

test("a case alias of a file is refused", async () => {
  await assert.rejects(read({ entries: [file({ entryPath: "same" }), file({ entryPath: "SAME" })] }), unsafe({ message: "ZIP has case-aliased paths." }));
});

test("a case alias of a parent directory is refused", async () => {
  await assert.rejects(read({ entries: [file({ entryPath: "server/a" }), file({ entryPath: "SERVER/b" })] }), unsafe({ message: "ZIP has case-aliased paths." }));
});

test("a mixed-case parent reused with the same spelling is accepted", async () => {
  assert.deepEqual([...(await read({ entries: [file({ entryPath: "Dir/a" }), file({ entryPath: "Dir/b" })] })).keys()], ["Dir/a", "Dir/b"]);
});

test("a path of 4096 distinct prefixes is accepted", async () => {
  assert.equal((await read({ entries: [file({ entryPath: Array.from({ length: 4096 }, () => "a").join("/") })] })).size, 1);
});

test("a path adding the 4097th distinct prefix is refused", async () => {
  await assert.rejects(read({ entries: [file({ entryPath: Array.from({ length: 4097 }, () => "a").join("/") })] }), tooLarge({ message: "ZIP has too many files and directories." }));
});

test("a path under an earlier file is refused", async () => {
  await assert.rejects(read({ entries: [file({ entryPath: "parent" }), file({ entryPath: "parent/child" })] }), unsafe({ message: "ZIP path crosses a file." }));
});

test("a file over an earlier file's subtree is refused", async () => {
  await assert.rejects(read({ entries: [file({ entryPath: "parent/child" }), file({ entryPath: "parent" })] }), unsafe({ message: "ZIP file replaces a directory." }));
});

test("a file over an earlier explicit directory's subtree is refused", async () => {
  await assert.rejects(read({ entries: [dir({ entryPath: "parent/child/" }), file({ entryPath: "parent" })] }), unsafe({ message: "ZIP file replaces a directory." }));
});

test("a directory after a file inside it is accepted", async () => {
  assert.deepEqual([...(await read({ entries: [file({ entryPath: "parent/child" }), dir({ entryPath: "parent/" })] })).keys()], ["parent/child"]);
});

test("a sibling sharing a name prefix is not a subtree", async () => {
  assert.deepEqual([...(await read({ entries: [file({ entryPath: "ab/c" }), file({ entryPath: "a" })] })).keys()], ["ab/c", "a"]);
});

for (const [label, declaredSize] of [
  ["a fractional", 1.5],
  ["a NaN", Number.NaN],
  ["an infinite", Number.POSITIVE_INFINITY],
  ["a negative", -1],
  ["an over-16 MiB", 16 * MiB + 1],
] as const) {
  test(`${label} declared size is refused before streaming`, async () => {
    await assert.rejects(read({ entries: [file({ entryPath: "f", chunks: [], declaredSize: declaredSize })] }), tooLarge({ message: SIZE }));
  });
}

test("a declared size of exactly 16 MiB passes the declared check", async () => {
  assert.equal((await read({ entries: [file({ entryPath: "f", chunks: [], declaredSize: 16 * MiB })] })).get("f")?.byteLength, 0);
});

test("a declared size of zero passes the declared check", async () => {
  assert.equal((await read({ entries: [file({ entryPath: "f", chunks: [Buffer.from("ab")], declaredSize: 0 })] })).get("f")?.toString(), "ab");
});

test("a declared size that would push the expanded total over 64 MiB is refused", async () => {
  const sixteen = new Uint8Array(16 * MiB);
  const full = [0, 1, 2, 3].map((i) => file({ entryPath: `f${i}`, chunks: [sixteen] }));
  await assert.rejects(read({ entries: [...full, file({ entryPath: "next", chunks: [], declaredSize: 1 })] }), tooLarge({ message: SIZE }));
});

test("a declared size reaching exactly 64 MiB total is accepted", async () => {
  const sixteen = new Uint8Array(16 * MiB);
  const files = await read({ entries: [0, 1, 2].map((i) => file({ entryPath: `f${i}`, chunks: [sixteen] })).concat(file({ entryPath: "last", chunks: [sixteen], declaredSize: 16 * MiB })) });
  assert.equal(files.size, 4);
});

test("a file streaming one byte past 16 MiB is refused", async () => {
  await assert.rejects(read({ entries: [file({ entryPath: "f", chunks: [new Uint8Array(16 * MiB), new Uint8Array(1)] })] }), tooLarge({ message: SIZE }));
});

test("streamed bytes pushing the expanded total past 64 MiB are refused", async () => {
  const sixteen = new Uint8Array(16 * MiB);
  await assert.rejects(read({ entries: [0, 1, 2, 3].map((i) => file({ entryPath: `f${i}`, chunks: [sixteen] })).concat(file({ entryPath: "next", chunks: [new Uint8Array(1)] })) }), tooLarge({ message: SIZE }));
});

test("a file's chunks are concatenated in order", async () => {
  assert.equal((await read({ entries: [file({ entryPath: "f", chunks: [Buffer.from("ab"), Buffer.from("cd")] })] })).get("f")?.toString(), "abcd");
});

test("a reader failure that is not a policy refusal becomes PLUGIN_ARCHIVE_INVALID", async () => {
  const broken: AgentPluginArchiveReaderPort = { async *entries() { throw new Error("corrupt central directory"); } };
  await assert.rejects(readArchive({ archive: EMPTY }, { reader: broken }), { name: "PluginInstallError", code: "PLUGIN_ARCHIVE_INVALID", message: "ZIP could not be read safely." });
});

test("a policy refusal raised by the reader passes through unchanged", async () => {
  const refusing: AgentPluginArchiveReaderPort = { async *entries() { throw new PluginInstallError("READER_CODE", "reader said no"); } };
  await assert.rejects(readArchive({ archive: EMPTY }, { reader: refusing }), { code: "READER_CODE", message: "reader said no" });
});

