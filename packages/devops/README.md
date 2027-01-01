# `@jini-ai/devops`

The Node static-export adapter gets `parse5` from DevOps dependencies.
Hosts do not install the parser separately.

DevOps capabilities are intentionally separate from application capability
providers such as auth, storage, and payments. Each capability has its own
public subpath and permission boundary.

## Entry points

| subpath | purpose |
|---|---|
| `./deploy` | The generic deploy seam: the `DeployTarget` port, the `DeployTargetToken` many-token, the guarded `deploy.publish` tool, and the `DeployTargetModule`/`DeployHostKit` contract. Ships no hosting vendor. |
| `./deploy/react/StaticSiteTab` | Static-site screen, `createStaticSiteTabProps` controller composition, and `bindStaticSiteTab`; requires host hooks, API ports, translators, timers, redaction policy, UI kit and product copy. Also available from `./deploy/react`. |
| `./source-control/site/credential-bindings` | `bindSourceControlCredentials` binds host validation, provider construction and secure-card transport for create/update/propose; repositories, keys and caller context remain request-scoped. |
| `./source-control` | Trusted provider catalogs, repository validation, export preview and commit orchestration. |
| `./static-export` | Manifest/app/writer-driven static export, path transforms and route/asset failure summaries. |
| `./static-export/node` | Explicit Node loopback app, artifact writer and theme-file inventory adapters. |
| `./packaging/electron` | Dependency staging, staged runtime closure checks, optional-peer contracts, archive byte verification, freshness and quiet-tree policies. |
| `./packaging/electron/typescript` | Host-supplied TypeScript AST adapter; TypeScript is a required peer. |
| `./backup/plan-store` | Node-backed in-memory backup plans with expiry and principal/workspace binding. |
| `./backup/push-jobs` | In-memory backup push jobs with progress, cancellation and bounded waits. |
| `./backup/site/credential-warnings` | Archive credential warnings (location + fixed kind label, never the value) over a host-injected secret-shape redactor. |
| `./backup/site/*` | Site backup/share-archive pieces (saved-keys port, download-copy HTML transforms); see `src/backup/site/README.md` for what the host injects. |
| `./checks/published-types` | Published type-surface, registry-drift, linked-package and captured-log checks. |
| `./checks/package-lock` | Pure npm package-lock publication check with a caller-supplied registry allowlist. Also available as `jini-check-package-lock`. |
| `./checks/coverage` | LCOV, floor, diff, disk-inventory and contamination/baseline policies. |
| `./checks/node` | Explicit filesystem, process, environment-loader and installer adapters. |
| `./local-dev` | Environment-file and listener lookup helpers, advisory free-port checks, and real preview binds with managed shutdown. |
| `./local-dev/dev-proxy-upstream` | Dropped-upstream lifecycle and `EventSource` reconnect handling for a dev reverse proxy, over structural ports; the host supplies the refusal answer. |
| `./ci-cd` | Reserved for pipeline definitions, run status, logs, cancellation, and deployment orchestration. |

Hosting targets live in the host, not in this package: the host writes each
target as a `DeployTargetModule` and hands it a `DeployHostKit` (the outbound
`fetch`, timeouts, and this package's naming, reachability and redirect-guard
helpers), so the module needs no imports of its own. `create()` returns a plain
`DeployTarget`. `DeployPublishOptions.responseHeaders` carries the headers every
published page should be served with; each target renders them its own way.

Public helpers and ports accept required argument objects followed by optional
argument objects. For example:

```ts
await target.publish({ files, projectName }, { responseHeaders });
```

Reachability requires a transport port with `fetch({ url }, { init })`. Polling
also requires `now({})` and `sleep({ ms })` ports. See
[API.md](https://github.com/AINSEP/Jini/blob/main/packages/devops/API.md) for the current port contracts.

Deployment stays independent from CI/CD: a pipeline may invoke a deployment,
but the two have different credentials, approval policies, lifecycle, and audit
requirements.

The root entry stays a domain marker. Import individual capabilities from their
subpaths; filesystem/process/archive port names are local to their capability.
See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/devops/API.md) for composition examples and port requirements. No helper
selects an application root, credential name or plugin descriptor filename for
the caller. Targets/ops/static-publish registries remain a separate extraction
design; only the generic `./deploy` seam ships here today.

Source control uses `HttpClientPort` from `@jini-ai/core/primitives`; the kit
passes the host's guarded client through unchanged. Packaging's delay-only port
is `SleepPort`. Deploy provider option bags use `UnknownRecord`, whose values
remain `unknown` rather than being restricted to JSON values. Public subpath
keys stay stable when source directories move.

## Site backup planning telemetry

The `site.backup.plan` operation marks a returned `planned: false` result as
failed unless its code is `REPOSITORY_NOT_PRIVATE`, which is an expected policy
refusal. Codes such as `PROVIDER_ERROR`, `UNAVAILABLE`, `PLAN_STALE`, and
`UNSAFE_FILE` count as failures. Thrown input validation, permission denial,
and host credential validation errors remain non-failure refusals. These
verdicts do not change the plan response or which errors are thrown.

## Deployment outbound policy

Reachability now requires `{ url, fetch, guard }` (polling also requires clock/sleep).
`DeploymentUrlGuard.assertSafeUrl({ raw, label })` supplies synchronous URL policy;
the paired fetch port MUST enforce DNS policy at connection time. A separate DNS
preflight is insufficient because it allows rebinding before the socket connects.
The deploy core imports neither platform nor undici.

```ts
import { checkDeploymentUrl } from '@jini-ai/devops/deploy';
import { createNodeReachabilityPorts } from '@jini-ai/devops/deploy/node';
import { assertSafePublicUrl, createValidatingLookup } from '@jini-ai/platform';
const ports = createNodeReachabilityPorts({ assertSafeUrl: assertSafePublicUrl, createValidatingLookup });
await checkDeploymentUrl({ url: 'https://example.com', ...ports });
```

The Node defaults reject unsafe public URLs and pin validation to the connection
through platform's validating lookup, which the host passes in (`assertSafeUrl`,
`createValidatingLookup`); devops no longer imports platform. `lookupImpl` overrides move from probe
options to `createNodeReachabilityPorts(required, { lookupImpl?, fetch? })`.
Default dispatchers remain shared; each override binding retains its own lazy
pool. HTTPS-only probes, manual redirects and existing deadlines are preserved.
The Node adapter attaches the validating Agent as a native fetch runtime extension,
preserving its identity across differing Node and undici dispatcher type versions.

## Wiring (local-dev boot listener)

`reserveBootListener` (`@jini-ai/devops/local-dev`): the host passes its server, port and already-resolved
bind host (its own env/flag precedence), and sets `autoStartPort` only for its production start.
`resolveBindHost` (same entry) takes the already-picked raw `--host`/env value and the fallback; the host
injects `source` (its flag/env label for the message) and `invalidHost` (its validation-error factory).

## Wiring (preview ports)

Create one `createPreviewPortPicker({ firstPort, lastPort }, { reservedPorts, isPortInUse })`
per host process and preview range. The host supplies the actual loopback bind and shutdown operations.
`picker.bind({ start, stop }, { ports })` tries the ordered candidate ports (ascending by default)
and advances only on address-in-use failures. Supply `isPortInUse` if an adapter wraps that error.
`start(port)` must resolve after the real bind and clean up partial starts it rejects. A returned
lease exposes `port` and `value`. Await `lease.stop()` to shut the server down and release its claim.
Concurrent stops share the same promise, and a failed stop leaves the claim in place for a retry.
`{ exactPort }` attempts only that port and bypasses the picker's reservations for hosts that
deliberately bind the same port on different addresses. The OS still controls whether it can bind.

## Wiring (dependency publication)

Call `verifyPackageLock({ lockfileText, allowedRegistries }, { requiredPackages })` after staging
an install and before replacing the live dependency tree. Refuse publication on any `{ ok: false }`
result and leave the previous install in place. Registry rules match an exact HTTP(S) origin and a
directory path. The check covers the npm v2/v3 package tree and any legacy dependency tree. Root
metadata needs no URL, and an unresolved bundle must be backed by a verified parent tarball.
This is a publication check, not an install-time network restriction or an integrity check.

```sh
jini-check-package-lock ./package-lock.json --registry https://packages.example.com/npm/ --required-package example
```

Repeat `--registry` for additional roots and `--required-package` for other direct packages. The CLI
exits `0` on success, `1` for a rejected lockfile or registry policy, and `2` for usage or file errors.
The verifier and CLI report the rejection reason and a safe entry locator when a specific entry is
at fault. An invalid or overly long key is identified by position. Resolved URLs are never printed.

## Wiring (dns due-bindings sweeper)

`startDomainBindingSweeper` (`@jini-ai/devops/dns`): the host injects its pre-bound due-bindings sweep
(absent → idle handle) and a REQUIRED unref'd timer `scheduler` (`{ every, after }`; the webhook worker's
`nodeWebhookDeliveryScheduler` fits structurally). Start it only in the process that serves the site.

## Libraries the source checks need

The source checks use large libraries that nothing else in this package needs.
They are optional peers, so add the ones your checks use. A missing library is
reported by name when the check loads.

| You use | Also install |
|---|---|
| `jini-first check` and `jini-first hook` | `typescript` |
| `./host-checks/ast` | `typescript` |
| Complexity checks in `./host-checks` and `jini-host-checks` | `typescript`, `eslint`, `@typescript-eslint/parser`, `eslint-plugin-sonarjs` |
| `./generated-app-checks` and `./generated-app-checks/oxlint` | `typescript`, `eslint`, `@typescript-eslint/parser`, `eslint-plugin-sonarjs` |

The package is tested with `typescript@5.9.3`, `eslint@10.15.0`,
`@typescript-eslint/parser@8.73.0` and `eslint-plugin-sonarjs@4.2.3`.
An app that imports one of these entries at run time, not only in CI, needs the
libraries in `dependencies`.

## Jini first

Install `@jini-ai/devops` and `typescript` as app dev dependencies. Use `jini-first search "what
you need"` before planning reusable code. Search prints up to five entry points
and their imports from the capability manifest shipped with this package.

### Pull request check

Run `jini-first check --base origin/main` locally against committed changes.
The check compares HEAD with the merge base, reports findings with the Jini
imports to use, and returns 1 on findings or errors. Add `--json` to emit an
array of findings on stdout. The check reads added dependencies, new JS/TS files, and newly introduced raw
timer calls and hard-coded webhook URLs. It also checks new generic exports in
files listed in the base branch's baseline or copy list. The reviewed names
`parseCron` and `mergePdfs` are also checked when newly exported from any source
file, including CommonJS export objects, or used as the whole stem of a new
source filename. For example, `parse-cron.ts` matches. The check leaves
unexported object keys and partial name matches alone.

Set `freezeCopies: true` in the base
policy to also reject net growth in each listed source file or directory.
The freeze counts nonblank lines in each production JavaScript or TypeScript
file, including newly added files. It applies even when a gap waiver is active.
Disabling the freeze or removing a frozen scope requires the owner-applied label.

A `Jini-Check:
@jini-ai/<package>` commit trailer requires an added import of the named
package in the PR's source diff. A trailer naming a specific subpath requires
that exact import. A trailer never suppresses a finding.

### Whole-tree check

`check --base` reads only what a pull request adds, so copies already in the app
stay unreported. `jini-first check --all` scans every tracked file as it is on
disk and reports every match: overlapping dependencies, guarded operations, stdio
JSON-RPC servers and each export that overlaps a Jini capability. Test files are
exempt. It honours `jini-first.allow.json` in the app root: a valid, unexpired
entry (path, reason, `jiniGap` link and expiry) waives its path, and an invalid or
expired entry is reported. It needs no base ref, returns 1 on any finding, and
takes `--json`.

Use a trusted workflow and install a pinned published guard outside the PR
checkout. Fetch full history so the guard can inspect the base SHA and compute
the merge base. Replace `<published-version>` and `<release-commit>` with the
release that ships the guard and its action.

```yaml
name: Jini first
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled, unlabeled]
permissions:
  contents: read
  pull-requests: read
jobs:
  jini-first:
    if: ${{ !github.event.pull_request.draft }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          ref: ${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install --prefix "$RUNNER_TEMP/jini-first" --ignore-scripts "@jini-ai/devops@<published-version>" typescript@5.9.3
      - uses: AINSEP/Jini/packages/devops/jini-first-action@<release-commit>
        with:
          base: ${{ github.event.pull_request.base.sha }}
          executable: ${{ runner.temp }}/jini-first/node_modules/.bin/jini-first
```

Apps can also run `./node_modules/.bin/jini-first check --base "$PR_BASE"` as
a step in an existing PR-only, non-draft job.

### Claude Code and Codex

Add this to the app's `.claude/settings.json`.

```json
{
  "hooks": {
    "PreToolUse": [{
      "matcher": "Write|Edit|MultiWrite|MultiEdit|NotebookEdit|Bash",
      "hooks": [{"type": "command", "command": "npx --no-install jini-first hook"}]
    }]
  }
}
```

The hook uses the installed manifest offline. For a direct invocation that
avoids the extra npm process, use `./node_modules/.bin/jini-first hook`.
Use `jini-first hook --warn` to add a PreToolUse advisory with the suggested
import and leave tool permissions unchanged. The hook checks new files and
package-manager add commands. Existing file edits and
test files are exempt from the write hook.

For Codex, add this app `AGENTS.md` rule and enable the PR check above. Codex
Cloud does not run the local Claude hook.

> Before planning a reusable capability, run `jini-first search "<words>"`.
> Use the matching Jini import. If the capability is missing, send the Jini
> steward a one-line spec and request a registered gap.

### Temporary gaps

Keep `jini-first.guard.json`, `jini-first.allow.json`, and `jini-gaps.json` in
the app root. Policy comes from the exact PR base SHA. In
`jini-first.guard.json`, use `baseline` and `copies` arrays of repository-relative
source paths and `ownerIds` containing the numeric GitHub account IDs of
repository owners authorized to apply the `jini-gap-approved` label. The action uses
GitHub label events to verify who most recently applied or removed the label.
Local CLI checks without that history evaluate findings without waivers.

The first pull request adding the guard file needs the approval label from the
bootstrap owner. The action defaults to the repository owner's account ID.
For an organization-owned repository, set its `bootstrap-owner-id` input to
the numeric account ID of the designated owner in the trusted workflow. Direct
CI invocations can pass that ID as `--bootstrap-owner-id`. After adoption,
changes to `ownerIds` need the label from an owner listed on the exact PR base.

An allowlist entry uses a path, reason, issue or inbox link (`jiniGap`), and
UTC expiry date. A matching entry in `jini-gaps.json` has the same fields
plus the specific Jini `entryPoint` whose capability is missing. Owners must
land both records on the app's base branch and apply `jini-gap-approved` to the PR
before a finding can be waived. Approval of new app-local exceptions does not
make head-branch entries usable in the same PR. An uninstalled dependency,
a code comment, and a self-written trailer provide no waiver.
Use `Jini-check: JINI GAP`, or `Jini-check: JINI GAP: <text>` with a note on what is missing, for a change covered by an approved registered gap.

Regenerate the catalog with `node --import tsx scripts/generate-capabilities.ts`.
The capability tables declare equivalent dependencies and source signals, and
the Jini guard verifies the checked-in manifest against the generator.

### Host guard building blocks

Import rationale and debt checks from `@jini-ai/devops/host-checks`. Import
the hook and error scanners from `@jini-ai/devops/host-checks/ast` with the
optional TypeScript peer installed. Complexity checks also need the other
[source-check libraries](#libraries-the-source-checks-need). The host chooses
paths, refs, file contents, policy and when to write baseline updates.

| Task | Entry point |
| --- | --- |
| Preserve rationale through refactors | Use `scanGitRationale` with a repository root, base ref and maintained-source predicate. Omit the target ref for unstaged edits and untracked source. `scanRationale` accepts preselected base and target content. Exact normalized comment text must survive within maintained source. Whole-file deletions are exempt. |
| Require React hook injection | Pass each host-selected TSX or JSX file and its source to `scanHookSource`. Returned keys are stable across changes to line numbers. |
| Check caught errors and failure copy | Pass files to `scanErrorSource` with optional overrides for vague copy, property names, copy sinks and trusted calls. `checkErrorRatchet` uses the historic adoption source when the trusted baseline is absent and also checks proposed rows against the HEAD baseline. Prepare mode returns candidate rows for the host to write after inspecting the reports. |
| Read debt from an integration base | Resolve trusted ancestry with `resolveTrustedDebtBase`, then use `debtAtBase` with a parser. Its missing-file callback reads only from that resolved tree. |
| Compare weighted allowances | Read a saved baseline with `parseFindingBaseline`, or just its rows with `readFindingRows`. Pass actual, proposed and trusted rows to `compareDebt`, optionally with `exactRenames` to carry primary and related paths forward. The report includes regressions, raised allowances, missing rows and stale rows. |

### Stop an app redefining a command Jini ships

Write the app's tool declarations to a JSON file (a list of ids, of `{ "id", "name" }`
objects, or an agent plugin's `jini-agent-tools.json`), then run this in CI:

```sh
pnpm exec jini-host-checks duplicate-tools --declarations tools.json --allow allowed-tools.json
```

Every duplicate is listed, not only the first. An allowlist entry is `{ "id", "reason" }`;
a missing reason or an entry that no longer matches anything fails too. In a test, call
`findDuplicateTools({ declared: registry.list({}) })` from `@jini-ai/devops/host-checks`.
The shipped list is generated from Jini's source and plugin manifests at release time.

What it cannot catch:

- The same feature under a different name, such as an app's `spreadsheet_style` beside `sheet_format`.
- A shipped command whose id is built at run time from parts, unless a plugin manifest also names it.
- Commands shipped by a newer Jini than the installed `@jini-ai/devops`, or by packages outside Jini.
- Tools the app never writes into the declarations file.

### Check GitHub Actions for fail-fast behavior

With `@jini-ai/devops` installed as a dev dependency, run this from the repository root and make it a required CI check.

```sh
pnpm exec jini-host-checks ci-workflow
```

The command reports all findings with the workflow file, job and step. It checks whether a prior failure can skip a check step, requires `strategy.fail-fast: false` on matrices, and flags `--bail`, recursive `pnpm run` without `--no-bail`, and `&&` between checks. It follows statically named scripts in repository package manifests, including workspace-filtered calls.

Checkout, toolchain and install steps can use normal setup gating. Checks may explicitly require a setup step to have succeeded. Publish, deploy, release, tag and push steps may stop on failure and must be gated on success. The guard analyzes workflow and package script text, so it cannot see commands generated at runtime or hidden in external actions or shell scripts.

For a custom setup script, add `# ci-guard-setup: <reason>` on the step's YAML property, for example `run: bash scripts/bootstrap.sh # ci-guard-setup: installs build dependencies`. This lets checks explicitly depend on that step's outcome. Recognized release commands and command findings still receive their usual checks. Marked setup steps must let failures surface. The check reports `continue-on-error: true`, `|| true`, `|| :` and `|| exit 0`.

To document a deliberate exception, put `# ci-guard-exception <rule>: <reason>` on the affected YAML property. Use the rule identifier from the finding.

### Finishing a staged site import

Call `backend.finishImport({ principalId, importId, outcome: "updated" })` after the host has
successfully applied the bundle from `stageCopyUpdate`. Staging alone leaves the import pending.
If the user discards a pending import or abandons the update, pass `outcome: "dropped"` once
all work using the stage has stopped. Keep the stage for a retryable failure.

Use the importing principal. Repeated calls preserve the first outcome and retry cleanup of the
import stage. The backend refuses active verification and site creation. It cannot observe an
external publisher, so wait for that publisher to finish before calling. No site directory or
published content is removed. New-site imports continue to use `completeOwner`.
