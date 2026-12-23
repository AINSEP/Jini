import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lutimes, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { LocalFsBlobStore } from "../blob-store.fs.js";

const DAY_AGO = new Date(Date.now() - 25 * 60 * 60 * 1000);

async function tempRoot(t: { onTestFinished: (cleanup: () => Promise<void>) => void }) {
  const directory = await mkdtemp(join(tmpdir(), "media-temporaries-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function file(path: string, modified = DAY_AGO) {
  await writeFile(path, "x");
  await utimes(path, modified, modified);
  return path;
}

test("opening the blob store removes only its own day-old temporaries", async (t) => {
  const rootDir = await tempRoot(t);
  const outside = await tempRoot(t);
  const blobs = join(rootDir, "ws", "w1", "blobs");
  const shard = join(blobs, "ab");
  await mkdir(shard, { recursive: true });
  const sha = "ab".repeat(32);
  const stale = [
    await file(join(shard, `.${randomUUID()}.tmp`)),
    await file(join(shard, `.${sha}.123.${randomUUID()}.tmp`)),
  ];
  const linkTarget = await file(join(outside, `.${randomUUID()}.tmp`));
  const link = join(shard, `.${randomUUID()}.tmp`);
  await symlink(linkTarget, link);
  await lutimes(link, DAY_AGO, DAY_AGO);
  await symlink(outside, join(blobs, "cd"));
  const kept = [
    await file(join(shard, sha)),
    await file(join(shard, `.${randomUUID()}.tmp`), new Date()),
    await file(join(shard, "notes.tmp")),
    await file(join(shard, `.${randomUUID()}.tmp.bak`)),
    await file(join(rootDir, `.${randomUUID()}.tmp`)),
    linkTarget,
    link,
  ];

  await new LocalFsBlobStore({ rootDir }).staleTemporariesRemoved;

  assert.deepEqual(stale.filter((path) => existsSync(path)), []);
  assert.deepEqual(kept.filter((path) => !existsSync(path)), []);
});

test("a sweep that fails does not reject", async (t) => {
  const rootDir = join(await tempRoot(t), "not-a-directory");
  await writeFile(rootDir, "x");
  await new LocalFsBlobStore({ rootDir }).staleTemporariesRemoved;
});
