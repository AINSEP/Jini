# L1 cloud evidence

L1's source fix already exists in `src/supervision/child-entries.ts`: the registry passes
`{ listener }` to the host handle. Do not close the bug from source inspection or from this
document. This gate prepares package-contract evidence; Tovu's packaged UI journey remains a
separate acceptance check. No results are recorded here.

## Source red/green

### Automated cloud collection

After the normal cloud install/build setup, use a clean committed checkout and Node 24. First run
the collector's own unit tests:

```sh
npm --prefix packages/sidecar run test -- scripts/l1-source-proof.test.ts
```

Then set `L1_EVIDENCE_DIR` to a **new** directory whose parent already exists, outside
`packages/sidecar`, and run:

```sh
node packages/sidecar/scripts/verify-l1-source.ts "$L1_EVIDENCE_DIR"
```

The collector makes disposable copies of sidecar's source, scripts and configuration, plus the
base TypeScript configuration. Red is copied from green and changes exactly the repaired
registration to the historical bare callback below. The checkout is never mutated, and no Git
write command is used. Installed dependencies are shared through links; dependency builds are a
prerequisite. Local cache directories remain disposable. Source/configuration symlinks are refused
so the mutation cannot write back through a link. Git status must be clean for sidecar and the base
tsconfig; the revision is not an attestation about other packages or installed dependency contents.

The green copy runs both parts of sidecar's typecheck and the three targeted test files below;
the red copy runs the identical tests. No typecheck is attempted on the intentionally invalid red
source. All green tests must pass, green/red test identities must match, and the four named crash,
replay and real-factory regressions must fail with the historical missing-listener error in red.
Other red failures must also report that listener mismatch (including assertion-wrapped errors).
The existing repeated-notification fixture invokes the absent listener as `callbacks[0]`; only
that named fixture also accepts Node's indexed-callback TypeError.
Import errors, empty/error suites, missing reports, skips and process interruption cannot count
as red proof. This intentionally fails closed when test names or failure wording change.

Retain the entire evidence directory. It includes raw stdout/stderr per command, both Vitest JSON
reports, incrementally written `commands.json`, and `mutation.json` with the revision, exact
mutation and fixed/mutated source SHA-256 values. Only after both typechecks, paired validation and
temporary-source cleanup succeed does the collector write `evidence.json` and print success JSON,
including Node version/platform/architecture. Failure exits 1, keeps available command logs and
does not write a successful manifest. A reused evidence directory is refused without overwriting
old results. The raw logs and paths need review/redaction before sharing externally.

The scope is `sidecar-source-red-green`. This does **not** replace the installed-package contract
or packaged Tovu journey below. No cloud run is claimed merely by adding this collector.

### Manual cloud collection

Use the cloud's installed checkout, from the Jini root. Node 24 is required for the standalone
TypeScript gate below. Run the existing regression tests together with the new gate tests:

```sh
npm --prefix packages/sidecar run test -- src/supervision/__tests__/child-entries.test.ts src/supervision/__tests__/child-exit-signal.test.ts scripts/l1-proof.test.ts
```

Also run `npm --prefix packages/sidecar run typecheck` in cloud; it now checks the development
scripts as well as the existing production/test sources.

For the red control, use a **separate disposable checkout** at the same revision, and change only
the repaired registration in `child-entries.ts` back to the historical bare callback:

```ts
entry.server.onExit((exit: ChildExit) => this.handleExit({ key, entry, exit }));
```

Run the same targeted command there. Vitest must fail on crash observation and synchronous replay,
with the object-shaped fixtures unchanged. The new proof test using the real factories must fail
too. A compile/setup/import failure alone is insufficient red evidence. The mutation deliberately
violates the typed contract; do not commit it or suppress its type error. Run the same command on
the unchanged fixed checkout for green. Retain both logs, commands, exit codes and the source SHA.
The negative-control test in `l1-proof.test.ts` also reproduces the bad call shape, but does not
replace this actual source mutation.

## Installed package contract

Build/package through the normal cloud release process. Set `L1_CONSUMER_ROOT` to a real consumer
directory containing its **copied installed** `node_modules/@jini-ai/sidecar`, and run from Jini:

```sh
node packages/sidecar/scripts/verify-l1.ts "$L1_CONSUMER_ROOT"
```

The gate resolves the public `./supervisor` and `./supervisor/node` exports from that directory.
The current package maps its `import` and `default` targets to the same files; Node's resolver uses
those default targets here. The gate refuses a workspace symlink or parent-directory fallback
outside the consumer root. It also requires the current package's sibling `child-entries.js` and
`child-exit-signal.js` artifacts to remain inside that root. This deliberately detects incomplete or
unexpected package layouts rather than importing source as a fallback.

The probe joins the **installed** registry and exit-signal factories using a real in-memory Node
`EventEmitter`. It asserts live eviction, original entry identity, one report per crash, independent
sites, synchronous late replay, deliberate stop, replacement safety and restart registration.
Success prints JSON only after all checks pass. JSON includes the scope `sidecar-package-contract`
and SHA-256 fingerprints of both public entrypoints and both lifecycle implementation files.
Failure prints a bounded diagnostic to stderr, exits nonzero and prints no successful JSON.
The probe starts no server and requires no credentials. It does not verify the complete transitive
dependency closure, operating-system process cleanup, host crash-safety rows or the renderer.

To associate this evidence with a packaged Tovu release, extract the **shell's actual `app.asar`**
with the existing Tovu packaging tools and use that extracted root. Include any unpacked files
needed by its runtime imports. Do not substitute the checkout, a staging tree, or the separate
`Resources/tovu` server payload: the shell owns the `createChildEntries` registration. Preserve the
JSON alongside the package filename/checksum, Jini and Tovu SHAs, platform and Node version.
Successful package-contract evidence is still only one part of L1 closure.

## Packaged Tovu acceptance (cloud/manual)

Use a disposable profile and two disposable sites in the packaged app. Keep the second site
running throughout the first site's crash and restart:

1. Start both sites; record the first child's actual PID and the displayed running state/port.
2. Terminate only that verified owned child unexpectedly. Do not click Stop or delete its entry
   first, since that would bypass the observer under test. Use Tovu's process-tree cleanup tooling
   to avoid leaving descendants behind.
3. Capture the first site's next host snapshot and card state: it must stop reporting running,
   lose the old live port, and record an unexpected exit. Confirm its crash-safety cleanup uses
   that original child's PID and leaves the second site's entry/row alone.
4. Press Start; prove a fresh child/handle is created and serves the site, the old crash reason
   clears, and the second site remains available. A screenshot alone cannot prove a new child.
5. Stop the restarted site normally; confirm no unexpected-exit report and no stale live port.
6. Quit and confirm all owned children are gone. Attach redacted snapshots/logs and screenshots.

The between-readiness-and-registration race is deterministic in the unit/package probe. Do not
claim to have reproduced that timing window merely by killing a site after it appears running.
