import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";
import { sql } from "kysely";
import { describe, expect, test } from "vitest";

import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { MigrationChecksumError, runMigrations, sourceChecksum } from "@jini-ai/db/migrate";
import { COMMERCE_CATALOG_SOURCE_DIGESTS } from "../migrations/checksums.js";
import { COMMERCE_CATALOG_ID, COMMERCE_CATALOG_STATEMENTS, migrateCommerceCatalog } from "../migrations/index.js";

/**
 * @file A live commerce database already has these tables and a ledger row for them, so the step
 * must neither run again nor be refused. `0000_catalog.host-step.txt` is the step such databases
 * ran, without its comments; it is the reference for the checksum and the statements.
 */

const RECORDED = "56fecf3aebb6e372ae017a51fb678c357bbe8ac2272f7da91768441c444330d6";
const LEDGER = "host_commerce_migrations";
const FIXTURE = fs.readFileSync(path.join(import.meta.dirname, "0000_catalog.host-step.txt"), "utf8");

/** Block and line comments removed, whitespace collapsed. Neither file holds `//` in a string. */
function digest(source: string): string {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1").replace(/\s+/g, " ").trim();
  return sourceChecksum({ text });
}

function fixtureStatements(): string[] {
  const start = FIXTURE.indexOf("[", FIXTURE.indexOf("COMMERCE_CATALOG_STATEMENTS"));
  const list = FIXTURE.slice(start, FIXTURE.indexOf("] as const;"));
  // The statements are backtick or double-quoted literals with no escapes or interpolation.
  return [...list.matchAll(/`([^`]*)`|"([^"]*)"/g)].map((match) => match[1] ?? match[2] ?? "");
}

function openKernel() {
  return openMemorySqliteKernel<unknown>({ open: (filePath, options) => new Database(filePath, options) });
}

type Kernel = ReturnType<typeof openKernel>;

/** A database as a host left it: the old step's tables and its ledger row. */
async function liveDatabase(checksum: string): Promise<Kernel> {
  const kernel = openKernel();
  for (const statement of fixtureStatements()) await kernel.execute(sql.raw(statement));
  await kernel.execute(sql.raw(`CREATE TABLE ${LEDGER} (id text PRIMARY KEY, checksum text NOT NULL, applied_at text NOT NULL)`));
  await kernel.execute(sql.raw(`INSERT INTO ${LEDGER} VALUES ('0000_catalog', '${checksum}', '2026-01-01T00:00:00.000Z')`));
  return kernel;
}

const migrate = (kernel: Kernel) => migrateCommerceCatalog({ kernel, runMigrations, ledgerTable: LEDGER });
const schema = (kernel: Kernel) => kernel.query<{ name: string; sql: string | null }>(
  sql.raw(`SELECT name, sql FROM sqlite_master WHERE name <> '${LEDGER}' AND tbl_name <> '${LEDGER}' ORDER BY name`));
const ledgerRows = (kernel: Kernel) => kernel.query(sql.raw(`SELECT id, checksum FROM ${LEDGER}`));

describe("catalog migration", () => {
  test("the recorded checksum and statements are those of the step live databases ran", () => {
    expect(digest(FIXTURE)).toBe(RECORDED);
    expect([...COMMERCE_CATALOG_STATEMENTS]).toEqual(fixtureStatements());
  });

  test("the step file is unchanged since it moved here", () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, "../migrations/0000_catalog.ts"), "utf8");
    expect(digest(source)).toBe(COMMERCE_CATALOG_SOURCE_DIGESTS["0000_catalog"]);
  });

  test("a database that already has the ledger row runs nothing", async () => {
    const kernel = await liveDatabase(RECORDED);
    try {
      expect(await migrate(kernel)).toEqual({ applied: [], alreadyApplied: [COMMERCE_CATALOG_ID], notes: [] });
    } finally {
      await kernel.close();
    }
  });

  test("a different recorded checksum is refused", async () => {
    const kernel = await liveDatabase("0".repeat(64));
    try {
      await expect(migrate(kernel)).rejects.toBeInstanceOf(MigrationChecksumError);
    } finally {
      await kernel.close();
    }
  });

  test("a fresh database gets the same tables and records the same row", async () => {
    const live = await liveDatabase(RECORDED);
    const fresh = openKernel();
    try {
      expect(await migrate(fresh)).toEqual({ applied: [COMMERCE_CATALOG_ID], alreadyApplied: [], notes: [] });
      expect(await ledgerRows(fresh)).toEqual([{ id: COMMERCE_CATALOG_ID, checksum: RECORDED }]);
      expect(await schema(fresh)).toEqual(await schema(live));
    } finally {
      await fresh.close();
      await live.close();
    }
  });
});
