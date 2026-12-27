# Download budgets

With the shared development tools package installed, run the check after the production build.

```sh
pnpm exec jini-app-weight <build-dir> <limits.json>
```

Keep a limits file in the consuming project. Fill in the budgets from its measured build and its delivery constraints.

```json
{
  "limits": {
    "firstLoadBytes": 250000,
    "largestScriptBytes": 200000,
    "allScriptBytes": 1000000
  }
}
```

Sizes are raw bytes. The first-load measure counts JS and CSS linked by `index.html`, including module preloads. The other measures account for the largest script and the sum of scripts in the asset directory, including lazy chunks. The checker exits with status 1 when a budget is exceeded or incomplete. It defaults to the `assets` directory and `/assets/` URLs. Set `assetsDirectory` in the limits file and pass an asset URL prefix as the third argument for a different build layout. A host with a hard asset-size cap should budget its largest script below that cap.

- **Load** page code, dictionaries, and large libraries when first needed. Load the active language and any required fallback. Cache content-hashed files long-term and give pages and API replies their own freshness policy.
- **Ask** once for each shared read. Document whether the result must be live, is fresh until an edit, or rarely changes. Explain repeated reads or polling alongside the read.
- **Store** changed data only. Give growing tables, logs, and folders a bound or cleanup policy, or document why growth is required.
- **Check** the built output against its saved limits. Reduce the first load before raising a limit, record the reason for increases in the pull request, and tighten limits when the build shrinks.
