import assert from "node:assert/strict";
import { test } from "vitest";
import { pickedSiteSchema } from "../../transfer/__tests__/preferred-schema.fixture.js";
const naming = { defaultSchema: "tovu", markerTable: "_tovu_transfer", unvalidatedTable: "pg_temp._tovu_unvalidated", schemaPrefix: "tovu_" };
const schemaName = (site: string) => pickedSiteSchema({ site, naming });
// Original naming assertions moved intact; these do not need a Postgres connection.
test("inspectTarget: the readable per-site schema for every site after the first, a safe identifier of at most 63 bytes", async () => {
  assert.equal(await schemaName("tovu-dev"), "tovu_tovu_dev");
  assert.equal(await schemaName("My Site"), "tovu_my_site");
  assert.equal(await schemaName("other-site"), "tovu_other_site");
  const long = "a-very-long-site-name-".repeat(5);
  assert.equal(await schemaName(long), await schemaName(long), "stable");
  assert.match(await schemaName(long), /^tovu_a_very_long_site_name_a_very_long_site_name_a_ver_[0-9a-f]{8}$/);
  assert.ok(Buffer.byteLength(await schemaName(long)) <= 63);
  assert.notEqual(await schemaName(long), await schemaName(`${long}x`), "a truncated name keeps a hash of the whole name");
  assert.match(await schemaName("---"), /^tovu_[0-9a-f]{8}$/);
  assert.match(await schemaName("café"), /^tovu_caf_[0-9a-f]{8}$/, "a name that loses characters keeps a hash, so 'café' and 'caf' differ");
  assert.match(await schemaName("My Site!"), /^tovu_my_site_[0-9a-f]{8}$/);
  assert.notEqual(await schemaName("public"), "public");
});
