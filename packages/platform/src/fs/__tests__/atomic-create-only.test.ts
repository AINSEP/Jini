import fs from "node:fs";
import * as asyncFs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { createFileAtomicAsync, type CreateOnlyFilesystem } from "../atomic-write.js";

const roots: string[] = [];
function target(): string { const root = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-create-")); roots.push(root); return path.join(root, "blob"); }
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const content = new TextEncoder().encode("complete-content");
const listing = (filePath: string) => fs.readdirSync(path.dirname(filePath));

/** Writes half the bytes, then fails the way a full disk does. */
const diskFillsUp: CreateOnlyFilesystem["open"] = async (file, flags, mode) => {
  const handle = await asyncFs.open(file, flags, mode);
  const write = handle.writeFile.bind(handle);
  handle.writeFile = async () => { await write(content.slice(0, 4)); throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); };
  return handle;
};
const noHardLinks = (code: string): CreateOnlyFilesystem["link"] => async () => { throw Object.assign(new Error("no links"), { code }); };

test.each(["hard links", "no hard links"])("a write failing partway leaves nothing, and a retry succeeds (%s)", async mode => {
  const filePath = target();
  const link = mode === "hard links" ? asyncFs.link : noHardLinks("ENOTSUP");
  await expect(createFileAtomicAsync({ filePath, content }, { fs: { ...asyncFs, link, open: diskFillsUp } })).rejects.toMatchObject({ code: "ENOSPC" });
  expect(listing(filePath)).toEqual([]);
  expect(await createFileAtomicAsync({ filePath, content }, { fs: { ...asyncFs, link } })).toEqual({ created: true });
  expect(fs.readFileSync(filePath)).toEqual(Buffer.from(content));
  expect(listing(filePath)).toEqual(["blob"]);
});

test.each(["EPERM", "ENOTSUP", "EOPNOTSUPP"])("falls back to an exclusive write when link answers %s", async code => {
  const filePath = target();
  const filesystem = { ...asyncFs, link: noHardLinks(code) };
  expect(await createFileAtomicAsync({ filePath, content }, { fs: filesystem })).toEqual({ created: true });
  expect(await createFileAtomicAsync({ filePath, content: new Uint8Array(1) }, { fs: filesystem })).toEqual({ created: false });
  expect(fs.readFileSync(filePath)).toEqual(Buffer.from(content));
  expect(listing(filePath)).toEqual(["blob"]);
});

test("of two concurrent creates exactly one wins and no temporary file is left", async () => {
  const filePath = target();
  const results = await Promise.all([createFileAtomicAsync({ filePath, content }), createFileAtomicAsync({ filePath, content })]);
  expect(results.filter(result => result.created)).toHaveLength(1);
  expect(fs.readFileSync(filePath)).toEqual(Buffer.from(content));
  expect(listing(filePath)).toEqual(["blob"]);
});

test("any other link failure rejects and removes the temporary file", async () => {
  const filePath = target();
  await expect(createFileAtomicAsync({ filePath, content }, { fs: { ...asyncFs, link: noHardLinks("EIO") } })).rejects.toMatchObject({ code: "EIO" });
  expect(listing(filePath)).toEqual([]);
});
