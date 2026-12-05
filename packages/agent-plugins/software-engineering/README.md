# `@jini-ai/agent-plugins/software-engineering`

Software Engineering v0.3.0 is one portable Agent Plugins 1.0.0 payload with an entry router and 125 on-demand skills. Resolve this subpath and stage only its directory through the agent-plugin lifecycle. The plugin registers no MCP server, hooks, dependencies or background tasks. Bundled skill scripts are reference resources, not install hooks. Host activation and permissions still apply.

The router is `skills/software-engineering/SKILL.md`. Load the named sub-skills through the host rather than using the six `references/` paths from v0.2.1. Supporting files and their hashes are recorded by skill in `sources.json`. `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md` record the applicable terms and upstream attribution.

## Regeneration

Use an AI Dev Shop checkout that contains the plugin exporter. Set `JINI_ROOT` to the Jini checkout, `ADS_REF` to the intended AI Dev Shop commit and `ADS_EXPORT_CACHE` to a scratch cache directory. From the AI Dev Shop root, run:

```sh
python3 framework/operations/scripts/export_plugin.py \
  --config "$JINI_ROOT/scripts/software-engineering.plugin-export.json" \
  --out "$JINI_ROOT/packages/agent-plugins/software-engineering" \
  --ads-ref "$ADS_REF" --cache "$ADS_EXPORT_CACHE"
```

The config lists the selected sources, upstream pins, router template and size budgets. This delivery records an AI Dev Shop worktree snapshot in `sources.json`. Prefer a committed source revision when one contains the complete export inputs. When the payload changes, review the inventory, advance the inner plugin version as appropriate and regenerate Jini's release catalog. The containing npm package version follows Jini's release process.

From the Jini root with the manifest validator built, check the bundle directly:

```sh
node --test --test-concurrency=1 packages/agent-plugins/software-engineering/__tests__/bundled-package.test.mjs
```
