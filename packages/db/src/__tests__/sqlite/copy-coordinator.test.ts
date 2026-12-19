import { lstat, mkdtemp, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createCopyCoordinator,
  listMigrationCopies,
  pruneMigrationCopies,
  quickCheckSqliteCopy,
  type PruneMigrationCopiesRequired,
} from "../../sqlite/index.js";

function recognizeTimestamp(name: string): number | undefined {
  const match = /^snapshot-(\d+)[a-z]?\.db$/.exec(name);
  return match ? Number(match[1]) : undefined;
}

const fs = { readdir, lstat, unlink };

function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe("SQLite copy coordination", () => {
  let opsDir: string;

  beforeEach(async () => {
    opsDir = await mkdtemp(path.join(tmpdir(), "sqlite-copies-"));
  });

  afterEach(async () => {
    await rm(opsDir, { force: true, recursive: true });
  });

  function file(name: string): string {
    return path.join(opsDir, name);
  }

  async function writeCopies(count: number): Promise<void> {
    for (let i = 1; i <= count; i += 1) await writeFile(file(`snapshot-${i}.db`), "123");
  }

  function prunePorts(overrides: Partial<PruneMigrationCopiesRequired> = {}): PruneMigrationCopiesRequired {
    return {
      opsDir,
      fs,
      recognizeTimestamp,
      verify: async () => true,
      held: () => new Set(),
      listProtected: async () => [],
      ...overrides,
    };
  }

  it("queues aliased directories independently of other lanes and recovers from a failed operation", async () => {
    const coordinator = createCopyCoordinator({});
    const started = gate();
    const completed = gate();
    const calls: string[] = [];
    const failure = new Error("backup interrupted");

    const first = coordinator.runExclusive({
      opsDir,
      work: async () => {
        started.resolve();
        await completed.promise;
        throw failure;
      },
    });
    await started.promise;
    const next = coordinator.runExclusive({
      opsDir: `${opsDir}/nested/..`,
      work: async () => { calls.push("same directory"); },
    });
    await coordinator.runExclusive({
      opsDir: file("nested"),
      work: async () => { calls.push("other directory"); },
    });
    expect(calls).toEqual(["other directory"]);

    const firstRejected = expect(first).rejects.toBe(failure);
    completed.resolve();
    await firstRejected;
    await next;
    expect(calls).toEqual(["other directory", "same directory"]);
  });

  it("registers protection after the active lane and releases it after the last overlapping reader", async () => {
    const { held, holdCopy, runExclusive } = createCopyCoordinator({});
    const stopPruning = gate();
    const firstReading = gate();
    const stopReading = gate();
    const copy = file("snapshot-1.db");
    const pruning = runExclusive({ opsDir, work: () => stopPruning.promise });
    const first = holdCopy({
      path: copy,
      work: async () => {
        firstReading.resolve();
        return stopReading.promise;
      },
    });
    await Promise.resolve();
    expect([...held()]).toEqual([]);

    stopPruning.resolve();
    await pruning;
    await firstReading.promise;
    const snapshot = held();
    const failure = new Error("restore interrupted");
    await expect(holdCopy({
      path: `${opsDir}/nested/../snapshot-1.db`,
      work: async () => { throw failure; },
    })).rejects.toBe(failure);
    expect(await runExclusive({ opsDir, work: async () => [...held()] })).toEqual([copy]);
    stopReading.resolve();
    await first;
    expect([...held()]).toEqual([]);
    expect([...snapshot]).toEqual([copy]);
  });

  it("lists only recognized regular files with regular sidecars, sorting ties by descending path", async () => {
    await writeFile(file("snapshot-3a.db"), "abcd");
    await writeFile(file("snapshot-3b.db"), "a");
    await writeFile(file("snapshot-3b.db-wal"), "12345");
    await symlink(file("snapshot-3b.db-wal"), file("snapshot-3b.db-shm"));
    await symlink(file("snapshot-3a.db"), file("snapshot-4.db"));
    await writeFile(file("invalid.db"), "a");
    await writeFile(file("other.db"), "a");
    const scan = {
      ...fs,
      readdir: async (directory: string) => [...(await readdir(directory)), "snapshot-7.db"],
    };

    await expect(listMigrationCopies({
      opsDir,
      fs: scan,
      recognizeTimestamp: name => name === "invalid.db" ? Number.NaN : recognizeTimestamp(name),
    })).resolves.toEqual([
      { filePath: file("snapshot-3b.db"), createdAt: 3, bytes: 6 },
      { filePath: file("snapshot-3a.db"), createdAt: 3, bytes: 4 },
    ]);
  });

  it("returns an empty listing for a missing directory and propagates other errors", async () => {
    const input = { opsDir: file("missing"), fs, recognizeTimestamp };
    await expect(listMigrationCopies(input)).resolves.toEqual([]);
    await writeFile(input.opsDir, "");
    await expect(listMigrationCopies(input)).rejects.toMatchObject({ code: "ENOTDIR" });
  });

  it("skips verification if the directory is empty or a publication is no longer the newest copy", async () => {
    const checked: string[] = [];
    const verify = async ({ path: candidate }: { path: string }) => {
      checked.push(candidate);
      return true;
    };
    const result = { removed: 0, freedBytes: 0 };
    await expect(pruneMigrationCopies(prunePorts({ verify }))).resolves.toEqual(result);
    await writeCopies(2);
    await expect(pruneMigrationCopies(prunePorts({
      verify,
      justWritten: file("snapshot-1.db"),
    }), { keep: 1 })).resolves.toEqual(result);
    expect(checked).toEqual([]);
  });

  it.each(["false verdict", "error"])("keeps all copies after a verifier %s", async variant => {
    await writeCopies(2);
    const verify = async () => {
      if (variant === "error") throw new Error("corrupt copy");
      return false;
    };
    await expect(pruneMigrationCopies(prunePorts({ verify }), { keep: 1 })).resolves.toEqual({
      removed: 0, freedBytes: 0,
    });
    expect((await readdir(opsDir)).sort()).toEqual(["snapshot-1.db", "snapshot-2.db"]);
  });

  it("fails before unlinking when protected copies cannot be read", async () => {
    await writeCopies(2);
    const error = new Error("journal unavailable");
    const ports = prunePorts({ listProtected: async () => { throw error; } });
    await expect(pruneMigrationCopies(ports, { keep: 1 })).rejects.toBe(error);
    expect((await readdir(opsDir)).sort()).toEqual(["snapshot-1.db", "snapshot-2.db"]);
  });

  it("respects the newest-five window, journal references, active holds and the removal limit", async () => {
    await writeCopies(10);
    await writeFile(file("snapshot-3.db-shm"), "1234");
    const coordinator = createCopyCoordinator({});
    const checked: string[] = [];
    const result = await coordinator.holdCopy({
      path: file("snapshot-4.db"),
      work: () => coordinator.runExclusive({
        opsDir,
        work: () => pruneMigrationCopies(prunePorts({
          justWritten: `${opsDir}/nested/../snapshot-10.db`,
          held: coordinator.held,
          listProtected: async () => [`${opsDir}/nested/../snapshot-5.db`],
          verify: async ({ path: candidate }) => {
            checked.push(candidate);
            return true;
          },
        }), { limit: 1 }),
      }),
    });
    expect(result).toEqual({ removed: 1, freedBytes: 7 });
    expect(checked).toEqual([file("snapshot-10.db")]);
    expect((await readdir(opsDir)).sort()).toEqual([
      "snapshot-1.db", "snapshot-10.db", "snapshot-2.db", "snapshot-4.db", "snapshot-5.db",
      "snapshot-6.db", "snapshot-7.db", "snapshot-8.db", "snapshot-9.db",
    ]);
  });

  it("limits a default pruning pass to twenty candidates", async () => {
    await writeCopies(27);
    await expect(pruneMigrationCopies(prunePorts())).resolves.toEqual({ removed: 20, freedBytes: 60 });
    expect((await readdir(opsDir)).sort()).toEqual([
      "snapshot-1.db", "snapshot-2.db", "snapshot-23.db", "snapshot-24.db", "snapshot-25.db",
      "snapshot-26.db", "snapshot-27.db",
    ]);
  });

  it("counts a selected copy without measured bytes and preserves slice semantics for custom limits", async () => {
    await writeCopies(3);
    const selectCopies = () => [
      { filePath: file("snapshot-2.db"), createdAt: 2 },
      { filePath: file("snapshot-1.db"), createdAt: 1 },
    ];
    await expect(pruneMigrationCopies(prunePorts({ selectCopies }), {
      keep: 1, limit: -1,
    })).resolves.toEqual({ removed: 1, freedBytes: 0 });
    expect((await readdir(opsDir)).sort()).toEqual(["snapshot-1.db", "snapshot-3.db"]);
  });

  it("rechecks protection just before each victim and does not backfill skipped slots", async () => {
    await writeCopies(3);
    let reads = 0;
    const held = () => (++reads === 1 ? new Set<string>() : new Set([file("snapshot-2.db")]));
    await expect(pruneMigrationCopies(prunePorts({ held }), { keep: 1, limit: 1 })).resolves.toEqual({
      removed: 0, freedBytes: 0,
    });
    expect(reads).toBe(2);
    expect((await readdir(opsDir)).sort()).toEqual(["snapshot-1.db", "snapshot-2.db", "snapshot-3.db"]);
  });

  it("finishes a selected victim's unlinks in order when aborted and counts already-missing files", async () => {
    await writeCopies(3);
    await writeFile(file("snapshot-2.db-wal"), "1234");
    const controller = new AbortController();
    const calls: string[] = [];
    const pruneFs = {
      ...fs,
      unlink: async (target: string) => {
        calls.push(target);
        if (target === file("snapshot-2.db")) {
          await unlink(target);
          controller.abort();
        }
        await unlink(target);
      },
    };
    await expect(pruneMigrationCopies(prunePorts({ fs: pruneFs }), {
      keep: 1, signal: controller.signal,
    })).resolves.toEqual({ removed: 1, freedBytes: 7 });
    expect(calls).toEqual([file("snapshot-2.db"), file("snapshot-2.db-wal"), file("snapshot-2.db-shm")]);
    expect((await readdir(opsDir)).sort()).toEqual(["snapshot-1.db", "snapshot-3.db"]);
  });

  it("propagates sidecar unlink errors and leaves earlier unlinks in effect", async () => {
    await writeCopies(2);
    const error = Object.assign(new Error("cannot remove sidecar"), { code: "EACCES" });
    const sidecar = file("snapshot-1.db-wal");
    const pruneFs = {
      ...fs,
      unlink: async (target: string) => {
        if (target === sidecar) throw error;
        await unlink(target);
      },
    };
    await expect(pruneMigrationCopies(prunePorts({ fs: pruneFs }), { keep: 1 })).rejects.toBe(error);
    expect(await readdir(opsDir)).toEqual(["snapshot-2.db"]);
  });

  it("accepts a real SQLite backup opened read-only and refuses missing and corrupt copies", async () => {
    const good = file("snapshot-1.db");
    const corrupt = file("snapshot-2.db");
    const missing = file("snapshot-3.db");
    new Database(good).exec("CREATE TABLE sample (id INTEGER)").close();
    await writeFile(corrupt, "not a database");
    const opened: Array<{ candidate: string; options: unknown; connection: Database.Database }> = [];
    const open: Parameters<typeof quickCheckSqliteCopy>[0]["open"] = (candidate, options) => {
      const connection = new Database(candidate, options);
      opened.push({ candidate, options, connection });
      return connection;
    };
    await expect(quickCheckSqliteCopy({ path: good, open })).resolves.toBe(true);
    await expect(quickCheckSqliteCopy({ path: corrupt, open })).resolves.toBe(false);
    await expect(quickCheckSqliteCopy({ path: missing, open })).resolves.toBe(false);
    expect(opened.map(({ candidate, options, connection }) => [candidate, options, connection.open])).toEqual([
      [good, { readonly: true, fileMustExist: true }, false],
      [corrupt, { readonly: true, fileMustExist: true }, false],
    ]);
    expect((await readdir(opsDir)).sort()).toEqual(["snapshot-1.db", "snapshot-2.db"]);
  });

  it("does not accept a non-exact quick-check result", async () => {
    const calls: string[] = [];
    await expect(quickCheckSqliteCopy({
      path: file("snapshot-1.db"),
      open: () => ({
        pragma: (source, options) => {
          calls.push(`${source}:${options.simple}`);
          return "ok\n";
        },
        close: () => { calls.push("close"); },
      }),
    })).resolves.toBe(false);
    expect(calls).toEqual(["quick_check:true", "close"]);
  });
});
