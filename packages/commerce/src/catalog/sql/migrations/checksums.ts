/** What a database that ran a catalog step recorded in its ledger. It never changes. */
export const COMMERCE_CATALOG_MIGRATION_CHECKSUMS = {
  "0000_catalog": "56fecf3aebb6e372ae017a51fb678c357bbe8ac2272f7da91768441c444330d6",
} as const;

/** sha256 of each step file as it stands (comments removed, whitespace collapsed): the edit guard.
 * It differs from the ledger checksum above because the step moved here with other import lines and
 * type arguments; its statements did not change. */
export const COMMERCE_CATALOG_SOURCE_DIGESTS = {
  "0000_catalog": "f9b8e2c81c44282f16da8be70aaad44ab02a7f71f37a0c77b8db721890fd8a02",
} as const;
