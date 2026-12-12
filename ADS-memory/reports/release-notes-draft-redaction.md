# Redaction changes

## Action needed

- Remove any imports of the proposed `SECRET_ENV_NAME_RE` export. It was removed because variable names cannot reliably identify credentials. Plugin stdio now masks every non-empty vault value except settings named `NODE_ENV`, `LANG`, `PREFIX` or `FEATURE_FLAG`. Reserve those names for non-secret settings.
- Review host tests that pin redacted output. For every `exactSecrets` caller, secrets of six or more characters now match as substrings, down from twelve. Shorter values still require token boundaries.
- Keep credentials out of schema field names. To make validation errors actionable, quoted field names of 1–19 letters, digits, underscores, dots or hyphens stay readable in `Unknown key`, `Missing key`, `Duplicate key` and `Unrecognized key` diagnostics unless they match an agent-failure secret shape. A short password echoed as a field name can therefore remain visible.
