# Contributing

## Dependency policy: minimum release age

A **new** dependency version must be at least **14 days old** before pnpm resolves it
(supply-chain hardening: freshly published, compromised releases are usually caught within days).

- Enforced in `pnpm-workspace.yaml`: `minimumReleaseAge: 20160` (minutes = 14 days; pnpm >= 10.16).
  `minimumReleaseAgeExclude` lists only `@jini-ai/*` (our own packages).
- Versions already in `pnpm-lock.yaml` are unaffected; `pnpm install --frozen-lockfile` installs the lockfile as-is.
- Adding or bumping a too-young version fails with a "no matching version ... minimumReleaseAge" error.
  Pick the newest release older than 14 days (`pnpm view <pkg> time --json`) and pin it.
- Do not add third-party packages to the exclude list except for an audited security fix, and say so in the commit message.

## Preparing a release

On a cloud runner, on a release branch with a clean tree and full git history:

```
pnpm install
pnpm release:prep <new version> --dry-run   # print the plan, write nothing
pnpm release:prep <new version>
```

It bumps every public package on the current version (and the ranges and export paths that name it),
folds the changesets added since the last release into the changelogs, advances the version of each
changed agent plugin, rebuilds, regenerates both plugin catalogs and then verifies the result. Packages
on their own version and older changeset files that were never folded are left alone.

It does not commit, tag or publish. Review and commit the diff, run Release candidate on that commit,
then push a `release-*` tag (see `.github/workflows/publish.yml`).
