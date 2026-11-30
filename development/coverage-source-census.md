# Source census alongside cloud coverage (J13, slice 1)

The existing coverage report now writes `coverage-source-census.json` and
`coverage-source-census.md` alongside its two measured-coverage reports:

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

This completes source-map reconciliation for package-owned `src` code. J13 still
needs fresh cloud measurement of omitted source, a packed-artifact census for
shipped code outside `src` (such as agent-plugin `.mjs` trees), and normalization
of `coverage-exceptions.md` into explicit file/axis/location records. The current
condensed ledger cannot safely supply those axes by inference.
