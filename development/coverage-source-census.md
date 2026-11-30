# Source census and exception review alongside cloud coverage (J13)

The existing coverage report writes `coverage-source-census.json` and
`coverage-source-census.md` alongside its two measured-coverage reports. It also
writes `coverage-exception-review.json` and `coverage-exception-review.md`:

```sh
node scripts/coverage-report.mjs report coverage-shards coverage-output
```

This reads downloaded coverage artifacts and source on disk. It does not run tests
or change package coverage filters or thresholds. Run it in the checkout matching
the coverage artifacts; the supplied revision labels the report but does not
validate artifact provenance. The existing shard matrix and artifact layout stay
the same.

The census discovers every `packages/*` workspace with a manifest and the nested
`packages/cms/forms` workspace. Packages without test commands and without `src`
remain visible. It walks each package's own `src`, including chat React code,
devops source-control code and agent-runtime skill/craft code, independently of
the Vitest configuration. It includes `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`,
`.mjs` and `.cjs`, including declarations. It omits test/spec files and directories
named `__tests__`, `__mocks__`, `__fixtures__`, `fixtures`, `test`, `tests`,
`node_modules`, `dist`, `coverage` and `.git`. It does not follow symlinks.

Each source file has one status and separate lines, branches and functions axes:

| Status | Meaning | Axis values |
| --- | --- | --- |
| `observed` | A map supplies at least one executable location | Exact covered/total counts and percentage; null for axes without locations |
| `unmeasured` | No map exists for this source file | null on all axes; unknown, never an invented 0% |
| `empty-map` | A map exists but supplies no executable locations | null on all axes; requires review, not automatic exception approval |
| `held` | Temporary owner hold on `packages/commerce` | null on all axes, even if stale commerce coverage is supplied |

The JSON schema version is 1. `packages` contains package path, manifest name,
test command (or null), hold reason (or null), and sorted source-file rows.
`outsideCensus` lists every observed map path absent from the source inventory.
Those maps remain in the existing measured report, so the census does not silently
discard measured packaging scripts or stale/foreign paths.

Missing source maps and empty maps add explicit warnings to the existing reports
and mark them partial. Existing measured totals still describe only observed
coverage maps. Held files remain visible without pretending they were measured.
No allowed exception is inferred from a filename, a rounded percentage, or a map
with zero executable locations.

The exception review expands the historical EXCEPTION rows in
`development/coverage-exceptions.md` into repository-relative files, including
the three chat brace alternatives and all comma-separated paths. BUG and
REFACTOR rows stay in their existing ledgers. Each expanded file gets separate
`lines`, `branches` and `functions` review records. These are review tasks, not
assertions that the historical claim applies to every axis.

Each JSON record includes the claimed kind, reason and detail, the original
ledger path/line/verbatim row, legacy cited line ranges (or null for a whole-file
claim), source-census status and observed axis counts and uncovered locations.
Lines use line numbers; branches preserve map IDs, arm indexes and full source
locations; functions preserve map IDs, names and declaration locations. Even
fully covered axes stay `pending-review`. IDs belong only to the supplied merged
map; they are not stable exception identifiers across runs.

The parser recognizes the existing ledger's four-cell rows, comma-space file
lists, one brace group, positive line/range lists and the `chat react/` alias.
It accepts only the documented historical kind spellings. Unsupported kinds,
malformed rows, invalid paths/ranges and unavailable ledgers become explicit
issues with their citations; they never silently approve or discard part of a
row. This is a bounded legacy-format importer, not a general Markdown parser.

All three axes remain unknown for missing maps and held commerce source. An axis
with no executable locations also keeps null counts. Paths absent from the
source census are marked `outside-census`, even when an old map exists for them.
Legacy line ranges are not promoted into branch or function locations. The
revision is a label and `provenance` is explicitly `unverified`; matching artifact
revisions still need validation before evidence can be approved.

Pending review records and ledger issues add warnings and mark the report
partial, including an otherwise fully measured run. No exceptions are applied
to the measured totals or census, and no source is removed from coverage. The
historical ledger currently expands to 21 files and 63 file/axis review records;
this is a review inventory, not 63 approved exceptions.

J13 still needs fresh cloud measurement of omitted source, review of every
exception against matching source/maps, a packed-artifact census for shipped
code outside `src` (such as agent-plugin `.mjs` trees), and validation of artifact
revisions. Source symlinks and declaration-only claims also need explicit review.
