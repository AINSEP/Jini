import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { atomicCreateSiteKeyFile } from "../files.js";

it("BUG J-B51: a failed fsync leaves no candidate key file behind", () => {
  const directory = fs.mkdtempSync(join(tmpdir(), "jini-key-"));
  const failure = Object.assign(new Error("fsync failed"), { code: "EIO" });
  try {
    expect(() => atomicCreateSiteKeyFile({
      filePath: join(directory, "site.hex"), hex: "aa".repeat(32), pid: 42, randomHex: () => "aaaa",
      directoryMode: 0o700, fileMode: 0o600,
      fs: { ...fs, fsyncSync: () => { throw failure; } },
    })).toThrow(failure);

    expect(fs.readdirSync(directory)).toEqual([]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
