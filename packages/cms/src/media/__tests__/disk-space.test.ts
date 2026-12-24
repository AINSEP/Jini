import assert from "node:assert/strict";
import { test } from "vitest";

import { reportingDiskFull } from "../disk-space.js";
import { MediaDiskSpaceError } from "../types.js";

const failing = (code: string) => async (): Promise<never> => { throw Object.assign(new Error(`${code}: /private/path`), { code }); };

test.each(["ENOSPC", "EDQUOT", "SQLITE_FULL"])("%s becomes a 507 naming the sizes and no path", async code => {
  await assert.rejects(reportingDiskFull({ neededBytes: 3 * 1_048_576, work: failing(code) }, { freeBytes: async () => 1_048_576 }), error => {
    assert.ok(error instanceof MediaDiskSpaceError);
    assert.equal(error.status, 507);
    assert.equal(error.message, "The server ran out of disk space while saving this file (needs 3 MB, 1 MB free). Free space or grow the disk.");
    return true;
  });
});

test("an unreadable free size is left out, and other faults pass through", async () => {
  await assert.rejects(reportingDiskFull({ neededBytes: 1, work: failing("ENOSPC") }, { freeBytes: failing("EIO") }), /\(needs 1 MB\)/);
  await assert.rejects(reportingDiskFull({ neededBytes: 1, work: failing("EACCES") }), { code: "EACCES" });
});
