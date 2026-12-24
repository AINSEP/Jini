import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { openPostgresKernel } from "@jini-ai/db/kernel/postgres";
import { withKernelSessionLock } from "@jini-ai/db/kernel";
import { createCommerceHostWorker } from "../worker.js";
import { databasePort } from "./database-port.js";

/**
 * @file The settlement lock on a real PostgreSQL. Skipped unless `COMMERCE_PG_URL` names a
 * database; it takes one advisory lock and writes nothing.
 */

const url = process.env.COMMERCE_PG_URL;

describe.skipIf(!url)("commerce settlement ownership: postgres", () => {
  test("a worker does not run while another session holds the known key", async () => {
    const pg = createRequire(path.resolve(import.meta.dirname, "../../../node_modules/@jini-ai/db/package.json"))("pg");
    const open = () => openPostgresKernel<unknown>({ pg, connectionString: url! }, { max: 3 });
    const holder = open();
    const contender = open();
    const warnings: string[] = [];
    let runs = 0;
    const worker = createCommerceHostWorker({
      kernel: contender, database: databasePort(contender), scope: { workspaceId: "ws", siteId: "site" }, owner: true, lockDirectory: "unused",
      active: async () => true, hasPending: async () => false, run: async () => { runs += 1; },
      warn: (message) => { warnings.push(message); },
    }, { schedule: () => () => {} });
    try {
      await withKernelSessionLock({
        kernel: holder,
        key: '["commerce:settlement-worker","ws","site"]',
        run: async () => {
          await worker.kick();
          await worker.close();
        },
      });
      expect(runs).toBe(0);
      expect(warnings).toEqual(["Another serving process owns payment settlement for this database."]);
    } finally {
      await worker.close();
      await holder.close();
      await contender.close();
    }
  });
});
