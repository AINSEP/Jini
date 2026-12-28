import nodeFs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGuardedFileReader, createNodeGuardedReaderFilesystem, type GuardedReaderFilesystem } from "../guarded-reader.js";
import { createWindowsGuardedReaderFilesystem } from "../guarded-reader-windows.js";

// Node on Windows exposes neither flag. The rest is the real filesystem of the test host.
const { O_NOFOLLOW: _noFollow, O_NONBLOCK: _nonBlock, ...windowsConstants } = nodeFs.constants;
const windowsLike = (overrides: Partial<GuardedReaderFilesystem> = {}): GuardedReaderFilesystem => ({
  ...createNodeGuardedReaderFilesystem({}), constants: windowsConstants as typeof nodeFs.constants, ...overrides,
});
const limits = { maxFileBytes: 1024, binarySniffBytes: 64, maxListedFiles: 10, maxWalkDepth: 4, maxWalkEntries: 100 };
const denyRules = { segments: new Set<string>(), filenamePatterns: [] };

let root: string;
beforeEach(() => {
  root = nodeFs.mkdtempSync(join(tmpdir(), "guarded-windows-"));
  nodeFs.writeFileSync(join(root, "a.txt"), "alpha");
  nodeFs.writeFileSync(join(root, "b.txt"), "bravo");
});
afterEach(() => { nodeFs.rmSync(root, { recursive: true, force: true }); });

const reader = (filesystem: GuardedReaderFilesystem) =>
  createGuardedFileReader({ rootPath: root, denyRules, limits, filesystem }, { descriptorRead: { rejectGrowth: true } });
const adapted = (overrides: Partial<GuardedReaderFilesystem> = {}) =>
  reader(createWindowsGuardedReaderFilesystem({}, { filesystem: windowsLike(overrides) }));

describe("guarded reader Windows adapter", () => {
  it("makes descriptor reads available where the native flags are missing", async () => {
    expect(() => reader(windowsLike())).toThrow(/O_NOFOLLOW/);
    expect(adapted().read({ relativePath: "a.txt" }).content).toBe("alpha");
    expect(Buffer.from(await adapted().readBytes({ relativePath: "a.txt", maxBytes: 10 })).toString()).toBe("alpha");
  });

  it("refuses a file replaced between the check and the open, and closes the descriptor", () => {
    const closed: number[] = [];
    const swapped = adapted({
      openSync: ((_path: nodeFs.PathLike, flags: number) => nodeFs.openSync(join(root, "b.txt"), flags)) as typeof nodeFs.openSync,
      closeSync: (fd: number) => { closed.push(fd); nodeFs.closeSync(fd); },
    });
    expect(() => swapped.read({ relativePath: "a.txt" })).toThrow(/could not be opened/);
    expect(closed).toHaveLength(1);
  });

  it("refuses a link in the final position without opening it", () => {
    const opened: nodeFs.PathLike[] = [];
    nodeFs.symlinkSync(join(root, "b.txt"), join(root, "link.txt"));
    const filesystem = createWindowsGuardedReaderFilesystem({}, { filesystem: windowsLike({
      openSync: ((path: nodeFs.PathLike, flags: number) => { opened.push(path); return nodeFs.openSync(path, flags); }) as typeof nodeFs.openSync,
    }) });
    const { O_RDONLY, O_NOFOLLOW } = filesystem.constants!;
    expect(() => filesystem.openSync(join(root, "link.txt"), O_RDONLY | O_NOFOLLOW)).toThrow(/link/);
    expect(opened).toEqual([]);
  });

  it("refuses when the volume reports no file identity", () => {
    const noIdentity = adapted({
      lstatSync: ((path: nodeFs.PathLike, options?: { bigint?: boolean }) => options?.bigint
        ? Object.assign(nodeFs.lstatSync(path, { bigint: true }), { ino: 0n }) : nodeFs.lstatSync(path)) as typeof nodeFs.lstatSync,
    });
    expect(() => noIdentity.read({ relativePath: "a.txt" })).toThrow(/could not be opened/);
  });
});
