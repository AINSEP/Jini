# Dependency raise 1224

**Final.** Draft pull request: https://github.com/AINSEP/Jini/pull/700

## Result

Our own lockfile no longer contains the affected domutils, image-size or parse5 versions. **An app that installs our packages still receives the affected domutils and image-size versions until it adds an override.** No parent package has a release with the fix, and workspace overrides do not reach an app. The READMEs now give the exact npm and pnpm overrides, and both were tested.

hono could not be raised yet because the fixed version is under 14 days old.

## Commits on `fix/dependency-advisories-1224`

Based on main at 7bb63f7c.

| Commit | Change |
| --- | --- |
| f571c292 | domutils 1.7.0 and 3.2.2 to 4.1.2 |
| a57a930e | image-size 1.2.1 to 2.3.0 under pptxgenjs |
| 6e9bb027 | parse5 7.3.0 to 8.1.1 under jsdom 25, jsdom 26 and the jsdom types |

Each commit has patch changesets for the packages whose README changed. No source code and no published dependency range changed. No version is new to the lockfile, so the 14-day rule was not touched.

## Each dependency

| Dependency | Who brings it in | Our tree | An app's install |
| --- | --- | --- | --- |
| domutils 1.7.0 | html-to-docx 2.0.0 > html-to-vdom 0.7.0 > htmlparser2 3.10.1 | fixed | needs the README override |
| domutils 3.2.2 | linkedom 0.18.15 > htmlparser2 10.1.0 | fixed | needs the README override |
| domutils 3.2.2 | mailparser > htmlparser2 10.1.0, also through html-to-text. Optional peer of `agent-plugins`, not in the original list | fixed | needs the README override |
| image-size 1.2.1 | pptxgenjs 4.0.1, which declares it but never loads it | fixed | needs the README override |
| parse5 7.3.0 | jsdom 25 and 26, `@types/jsdom`. Development only | fixed | already 8.1.1 with jsdom 27 or later, which the READMEs now recommend |
| hono 4.13.23 | @modelcontextprotocol/sdk | **open** | already 4.13.28 |
| plist, http-cache-semantics | nobody | not present | not present |

- **hono:** GHSA-fchq-xxfc-3c5m is low severity and concerns the AWS Lambda adapters, not denial of service. 4.13.26 was published on 2026-12-12 and passes the age rule on **2026-12-26 at 13:21 UTC**.
- **Advisory ranges:** they come from `pnpm audit`, which confirmed the patched versions in the task. The GitHub advisory database was not reachable from this machine for a second check.

## `pnpm audit`

| | High | Moderate | Low |
| --- | --- | --- | --- |
| Before | 28 | 36 | 3 |
| After | 22 | 29 | 3 |

All six domutils advisories, both image-size advisories and the parse5 advisory are gone. Nothing new appeared.

## Consumer proof

Each package was installed with npm into an empty folder outside the workspace, with all its optional peers. Install scripts were off. The packed packages declare the same dependencies as 0.7.50 on npm.

| Package | npm 0.7.50 | Packed, no override | Packed, README override |
| --- | --- | --- | --- |
| `file-processor` | domutils 1.7.0; image-size 1.2.1, 2.3.0; parse5 8.1.1 | same | domutils 4.1.2; image-size 2.3.0; parse5 8.1.1 |
| `office` | domutils 3.2.2, 4.1.2; image-size 1.2.1; parse5 8.1.1 | same | domutils 4.1.2; image-size 2.4.0; parse5 8.1.1 |
| `agent-plugins` | domutils 3.2.2 | same | domutils 4.1.2 |
| `mcp` | hono 4.13.28; parse5 8.1.1 | same | same |
| `cms` | parse5 8.1.1 | same | same |

With npm 0.7.50 of `file-processor`, `office` and `agent-plugins` in one app, `npm audit` lists eight domutils and image-size advisories without the overrides and none with them. pnpm with the README's pnpm form also resolves only fixed versions.

## Output comparison

Real Word files (rich HTML, paged with header and footer, and through `office`), a PowerPoint file, Word import, document edits and an HTML mail were produced and compared part by part.

- App install, without and with overrides, npm and pnpm: 74 of 74 items identical.
- Workspace, main and this branch: 73 of 73 identical. Mail parsing was only compared in the app install.
- Timestamps, UUIDs and random picture file names were normalised first. Two runs of the same install differ only in those.
- In that sample no domutils function was called. linkedom and html-to-docx only use the parser part of htmlparser2.

## Tests

Full suites, on main and on this branch:

| Package | Main | Branch |
| --- | --- | --- |
| file-processor | 260 passed | 260 passed |
| office | 217 passed | 217 passed |
| mcp | 2671 passed | 2671 passed |
| agent-plugins | 3525 passed, 2 skipped | same |
| canvas | 1082 passed | same |
| cms | **22 failed**, 11943 passed | **21 failed**, 11944 passed |
| cookie-consent | 450 passed | same |
| devops | **2 failed**, 3175 passed | **2 failed**, 3175 passed |
| diagnostics | 1511 passed | same |
| platform | 4038 passed, 5 skipped | same |
| ui | 9024 passed | same |
| vibecoding | 439 passed | same |
| agent-door | 87 passed | same |
| agentic | 1521 passed | same |
| chat | 5638 passed, 1 skipped | same |
| commerce | 1546 passed, 2 skipped | same |
| connectors | 290 passed | same |
| db | 1443 passed | same |
| integrations | 3074 passed | same |
| provider-plugins | 1456 passed | same |
| theming | 90 passed | same |
| ui-kit | 252 passed | same |
| user-management | 2847 passed | same |
| voice | 323 passed, 1 skipped | same |
| admin | 8881 passed | 8881 passed |

### Failures

- **cms, on main too:** `Error: Test timed out in 5000ms.` Every one is a PGlite test on a loaded machine, and the affected files change from run to run. The 24 files that failed on either side were run again. With the default limit, 6 tests failed on the branch and 3 on main, again only timeouts. With `--testTimeout=60000`, all 411 pass on both. No test or config was changed.
- **devops, on main too:** `Error: listen EAFNOSUPPORT: address family not supported ::1`. Two cases of `preview-port-picker.test.ts` need IPv6, which this machine lacks.

### Build and CI checks on the branch

Build passes on both trees. These pass on the branch with Node 24: typecheck, typecheck with DOM declarations, guard, API surface, complexity, size, hook injection, why-comments, log safety, error gate, plugin guard, plugin content (1908), jsdom compatibility (25), command surface and routine tests, React Native module tests, packed-install tests (174) and the packed install of every package. The integration workspace step passes but finds no test files. The error gate only warns: it lists 528 entries, and this branch changes no source code. Generated files did not go stale, so none were regenerated.

The first baseline test run was thrown away because its build had not finished. The numbers above come from a complete build of both trees.

## Not verified

- GitHub CI has not run, because its jobs skip draft pull requests.
- The Semgrep rule check (needs its container) and the Metro smoke job were not run.
- The change was tested on main at 7bb63f7c. Main has since gained #698 and #699, which were not merged in.
- domutils 4 is an ES module, so the override needs Node 20.19 or later, or 22.12 or later. It was run on Node 24 only.

## Open choices

1. **hono.** Recommended: from 2026-12-26 13:21 UTC, change the workspace override to `hono@>=4.0.0 <4.13.26` with `^4.13.26`.
2. **linkedom in `office`.** It is a normal dependency, so every `office` app is affected.
   - Keep it with the README override. Recommended, because the affected functions are not used.
   - Replace it with jsdom. This rewrites three files, adds a much larger dependency and does not suit the browser editor.
   - Ask linkedom to move to htmlparser2 12. No cost to us, but no date.
   - `linkedom/worker` also contains its own old copy of domutils, which no override or audit sees. linkedom passes its own functions to the selector engine, and none of the copied ones ran in the sample.
3. **html-to-docx in `file-processor`.** Replacing it means writing our own HTML to Word conversion. Recommended: keep it with the override.
4. **pptxgenjs.** Its last release was June 2025. Recommended: keep it with the override, since it never loads image-size.
5. **Other advisories in our lockfile.** tar 7.5.24 (e2b), mermaid 11.16.0 (Excalidraw) and ip-address 10.3.1 (MCP SDK) also have denial-of-service advisories. New installs already receive tar 8.2.0 and mermaid 11.17.2, and ip-address 10.7.8. Recommended: a separate small lockfile update.
