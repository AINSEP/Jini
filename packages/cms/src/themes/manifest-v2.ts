import { isObject, checkApiVersion, checkNonemptyString, checkVersionField, checkTier, checkFontStylesheets, checkEngine, checkTokens, checkLicense, checkOptionalArray, checkPartials, checkRenderer } from "./manifest-v2-fields.js";
import type { JsonValue } from "@jini-ai/core/primitives";

import { parseTemplateFor, rejectTemplateFor } from "./template-applicability.js";

/** One finding from any check module — a rule id (grep-able, stable across message rewording), a
 * human-readable message, and the package-relative path it concerns, when the finding is
 * file-scoped rather than manifest- or package-wide. */
export interface ThemeValidationIssue {
  readonly ruleId: string;
  readonly message: string;
  readonly path?: string;
}

/**
 * @file Strict schema check for a `theme.json` declaring `apiVersion: 2` — the settled shape from
 * `development/docs/themes/theme-authoring-guide-v2.md` §5, made `additionalProperties: false` at the
 * top level (§16: "Unknown top-level manifest fields REJECTED (fail-closed)").
 *
 * ONLY invoked when `raw.apiVersion === 2` (see `validate-theme-package.ts`'s orchestrator). As of the
 * 2026-08-18 Milestone 3 migration, all seven built-in static themes (`content/themes/static/*`) declare
 * `apiVersion: 2` and run through THIS module — it is production-critical, not speculative. A theme
 * with no `apiVersion` field (a v1 theme, none of which remain among the built-ins, but a site-authored
 * or marketplace one still can be) is unaffected, validated through `loadTheme()`'s own existing
 * (loose, v1) parsing instead, unchanged.
 *
 * Deliberately does NOT re-implement `loadTheme()`'s own already-enforced rules (tier validity,
 * `build.source: "compiled"`'s three conditional requirements, the `sourceDir`/generated-directory
 * conflict) — those stay the single source of truth there; this module's checks are ADDITIVE:
 * `apiVersion`/`$schema` shape, top-level field closure, and the v2-only restructured fields
 * (`engine` as an object, `tokens` as a nested object, `authors`/`license`/`attributions`) nothing
 * else validates yet.
 *
 * Declared `scripts` use the shared consent declaration validator. `assets` and `ai` remain LIGHT
 * on shape: their target shape is not concretely pinned down enough to enforce strictly without inventing scope beyond what the design doc settled
 * (the doc itself marks `ai` "NOT YET IMPLEMENTED anywhere", §12), so neither gets a
 * dedicated `isObject`/field-shape check here — only whatever generic JSON-object closure the
 * top-level schema already implies. They are NOT light on the unimplemented-field policy, though:
 * both (plus dead `pages`) are unread by the loader (§15's field table; verified below) and get the
 * same `v2-*-unimplemented` treatment as `partials`/`renderer`/`tokens`/`engine`, via the generic sweep
 * described next. Tightening their SHAPE checking is future work once an actual implementation settles
 * it; tightening whether declaring them is safe is this fix.
 *
 * `engine` (object-valued), nested `tokens`, `partials`, and `renderer` get a STRONGER treatment than
 * merely "light" (2026-08-19 architecture audit finding 3): each is still schema-checked when present
 * (an actually malformed one is a hard error at any profile), but ALSO carries its own
 * `v2-*-unimplemented` finding whenever present, valid or not — `loadTheme()` does not read any of
 * these four fields today (see each check's own comment for the exact loader line that proves it), so
 * "schema-valid" must not silently mean "the runtime will honor this." `profiles.ts`'s
 * `resolveSeverity` recognizes any `v2-*-unimplemented` rule id by NAMING CONVENTION (not a manually
 * maintained list — see its own doc) and makes that a `warning` under `author` (drafting ahead of the
 * loader is the design doc's own stated intent for `[TARGET]` fields) and a hard `error` under
 * `install`/`publish` — a package must not actually be installed or listed while claiming a field the
 * runtime will silently ignore. This closes the exact repro the audit found: a marketplace fixture
 * declaring `partials.hero.source` used to pass `validateThemePackage({ profile: "install" })` cleanly
 * and then render with that partial unresolved, because the runtime reads `slots`, never `partials`.
 *
 * The closing sweep derives unsupported findings from `V2_FIELD_SUPPORT`. Every recognized key
 * has one classification: loader input, descriptive metadata, or unsupported. Adding a key without
 * classifying it as loader input or metadata must keep it unsupported. Dedicated checks for defined
 * tokens/partials/renderer suppress only their generic duplicate; explicit undefined still reaches
 * the generic sweep. Profile severity continues to depend on the unchanged rule IDs.
 *
 * `modes`/`defaultMode`/`slots` are accepted with NO unimplemented finding, for the opposite reason
 * from the previous paragraph: they are REAL, load-bearing v1 fields `loadTheme()` reads flat off the
 * manifest root, completely apiVersion-agnostic (`theme.ts`'s manifest-parse block) — `slots` drives
 * which root partial file satisfies which named slot, `modes`/`defaultMode` drive dark/light token
 * switching. The design doc's own worked example nests `defaultMode`/`modes` under `tokens` instead —
 * that shape is UNIMPLEMENTED (`readLightTokens` hardcodes the filename `tokens.light.json`, it never
 * reads a `tokens.modes` mapping), so migrating a real theme to the doc's nested shape would silently
 * stop `loadTheme()` from finding `modes`/`defaultMode` at all, breaking dark/light mode for every
 * multi-mode theme (this is exactly what the nested-`tokens` `v2-tokens-unimplemented` check above
 * exists to catch). Keeping these flat here matches what the runtime actually does today.
 *
 * `pages` (an array of page ids) is NOT grouped with `modes`/`defaultMode`/`slots` above, despite
 * `theme-authoring-guide-v2.md` §17's worked examples listing it alongside them — `loadTheme()` does
 * not parse it into `ThemeManifest` at all (confirmed dead: no read anywhere in `src/`, verified by
 * repo-wide grep, not by trusting this file's own prior claim that it was "carried the same way" as
 * the three real fields). It gets the generic `v2-pages-unimplemented` sweep finding like
 * `assets`/`ai` above.
 */

/** One classification per recognized key. Unknown keys are rejected; recognized keys without
 * a loader/metadata classification stay unsupported by default. Metadata describes the package,
 * not runtime capabilities. `engine` is read only in number form and retains its bespoke shape check.
 * Keep this inventory aligned with the loader's manifest parser, not authoring examples.
 */
const V2_FIELD_SUPPORT: ReadonlyMap<string, "loader" | "metadata" | "unsupported"> = new Map([
  ["$schema", "metadata"],
  ["apiVersion", "loader"],
  ["id", "loader"],
  ["name", "loader"],
  ["version", "loader"],
  ["tier", "loader"],
  ["engine", "loader"],
  ["compatibility", "metadata"],
  ["description", "loader"],
  ["author", "loader"],
  ["license", "metadata"],
  ["authors", "metadata"],
  ["attributions", "metadata"],
  ["category", "metadata"],
  ["tags", "metadata"],
  ["tokens", "unsupported"],
  ["fonts", "loader"],
  ["fontStylesheets", "loader"],
  ["allowedVendorFolders", "metadata"],
  ["renderer", "unsupported"],
  ["partials", "unsupported"],
  ["regions", "loader"],
  ["scripts", "loader"],
  ["assets", "unsupported"],
  ["ai", "unsupported"],
  ["build", "loader"],
  ["modes", "loader"],
  ["defaultMode", "loader"],
  ["pages", "unsupported"],
  ["slots", "loader"],
  ["templates", "loader"],
  ["templateFor", "loader"],
  ["publishedPages", "loader"],
]);

function isVendorFolder(name: unknown): boolean {
  if (typeof name !== "string" || !name.trim()) return false;
  return name !== "." && name !== ".." && !name.includes("\0") && !/[\\/]/.test(name);
}

function vendorFolderIssues(value: unknown): ThemeValidationIssue[] {
  if (value === undefined || (Array.isArray(value) && value.every(isVendorFolder))) return [];
  return [{ ruleId: "v2-allowed-vendor-folders", message: "theme.json: allowedVendorFolders must be an array of individual folder names" }];
}

const V2_BESPOKE_UNIMPLEMENTED: ReadonlySet<string> = new Set(["tokens", "partials", "renderer"]);

const V2_BUILD_SOURCES: ReadonlySet<string> = new Set(["authored", "compiled"]);
/** Widened from `loadTheme()`'s current closed 3-value union (`theme.ts`'s `parseThemeBuildInfo`) per
 * the design doc §6's "TARGET-widened" framing — descriptive only, matching that field's own real
 * behavior (nothing branches on it). Still fail-closed: an unrecognized string is REJECTED here,
 * where the real v1 parser instead silently drops it — the whole point of the strict v2 schema. */
const V2_BUILD_FRAMEWORKS: ReadonlySet<string> = new Set([
  "react",
  "vue",
  "angular",
  "svelte",
  "astro",
  "solid",
  "qwik",
  "web-components",
]);

/** Reject any top-level key schema v2 does not recognize — the `additionalProperties: false` rule. */
function checkUnknownTopLevelFields(raw: Record<string, unknown>): ThemeValidationIssue[] {
  const issues: ThemeValidationIssue[] = [];
  for (const key of Object.keys(raw)) {
    if (!V2_FIELD_SUPPORT.has(key)) {
      issues.push({
        ruleId: "v2-unknown-field",
        message: `theme.json: unrecognized top-level field '${key}' (schema v2 is additionalProperties: false)`,
      });
    }
  }
  return issues;
}

/** Flag unsupported recognized keys in manifest insertion order, after the bespoke checks.
 * Defined tokens/partials/renderer already have specific findings; explicit undefined keeps the
 * generic finding. Unknown keys have their own rejection and never get an unsupported finding.
 */
function checkUnimplementedFieldSweep({ raw }: { raw: Record<string, unknown> }): ThemeValidationIssue[] {
  const issues: ThemeValidationIssue[] = [];
  for (const key of Object.keys(raw)) {
    // Unknown keys and flagged fields already have their own specific rule id above.
    const support = V2_FIELD_SUPPORT.get(key);
    const bespoke = V2_BESPOKE_UNIMPLEMENTED.has(key) && raw[key] !== undefined;
    if (!V2_FIELD_SUPPORT.has(key) || support === "loader" || support === "metadata" || bespoke) continue;
    issues.push({
      ruleId: `v2-${key}-unimplemented`,
      message: `theme.json: ${key} is not yet read by the runtime loader (theme.ts) — this declaration will be silently ignored`,
    });
  }
  return issues;
}

/**
 * Strictly parse a raw `theme.json` object already known to declare `apiVersion: 2`.
 *
 * @param required.raw - The parsed `theme.json` content.
 * @returns Every schema violation found; empty means the manifest is v2-schema-clean. Does not throw.
 * @complexity O(k) in the manifest's own (small, fixed) key count.
 */
export function validateManifestV2(
  required: { raw: Record<string, unknown>; validateScripts: (required: { scripts: unknown }) => { problems: readonly string[] }; isSourceDirGeneratedConflict: (required: { sourceDir: string }) => boolean },
  _optional: Record<string, never> = {}
): ThemeValidationIssue[] {
  const { raw, validateScripts, isSourceDirGeneratedConflict } = required;
  const issues: ThemeValidationIssue[] = [];
  issues.push(...checkUnknownTopLevelFields(raw));
  issues.push(...validateScripts({ scripts: raw.scripts }).problems.map(message => ({ ruleId: 'v2-scripts', message: `theme.json: ${message}` })));

  issues.push(...checkApiVersion({ value: raw.apiVersion }));
  issues.push(...checkNonemptyString({ value: raw.id, ruleId: "v2-id", message: "theme.json: id must be a non-empty string" }));
  issues.push(...checkNonemptyString({ value: raw.name, ruleId: "v2-name", message: "theme.json: name must be a non-empty string" }));
  issues.push(...checkVersionField({ value: raw.version }));
  issues.push(...checkTier({ value: raw.tier }));
  issues.push(...vendorFolderIssues(raw.allowedVendorFolders));
  issues.push(...checkFontStylesheets({ value: raw.fontStylesheets }));
  // The runtime parser owns this contract too: schema acceptance must never hide loader rejection.
  try {
    parseTemplateFor({ onInvalid: rejectTemplateFor, value: raw.templateFor, ...(Array.isArray(raw.templates) ? { templates: raw.templates.map(String) } : {}) });
  } catch (error) {
    issues.push({ ruleId: "v2-template-for", message: (error as Error).message });
  }

  issues.push(...checkEngine({ value: raw.engine }));
  if (raw.tokens !== undefined) issues.push(...checkTokens({ value: raw.tokens }));

  issues.push(...checkLicense({ value: raw.license }));
  issues.push(...checkOptionalArray({ value: raw.authors, ruleId: "v2-authors-shape", message: "theme.json: authors must be an array of { name, url? } in schema v2" }));
  issues.push(...checkOptionalArray({ value: raw.attributions, ruleId: "v2-attributions-shape", message: "theme.json: attributions must be an array in schema v2" }));

  if (raw.partials !== undefined) issues.push(...checkPartials({ value: raw.partials }));

  issues.push(...checkOptionalArray({ value: raw.regions, ruleId: "v2-regions-shape", message: "theme.json: regions must be an array of strings" }));

  if (raw.renderer !== undefined) issues.push(...checkRenderer());

  // Product-specific lineage/skipLiquidAllowlist are unknown keys and remain rejected above.

  if (raw.build !== undefined) {
    issues.push(...validateBuildV2({ build: raw.build, isSourceDirGeneratedConflict }));
  }

  issues.push(...checkUnimplementedFieldSweep({ raw }));

  return issues;
}

function checkBuildSource(build: Record<string, JsonValue>): ThemeValidationIssue[] {
  if (build.source === undefined || (typeof build.source === "string" && V2_BUILD_SOURCES.has(build.source))) {
    return [];
  }
  return [
    {
      ruleId: "v2-build-source",
      message: `theme.json: unrecognized build.source ${JSON.stringify(build.source)} — expected 'authored' or 'compiled'`,
    },
  ];
}

function checkBuildFramework(build: Record<string, JsonValue>): ThemeValidationIssue[] {
  if (build.framework === undefined || (typeof build.framework === "string" && V2_BUILD_FRAMEWORKS.has(build.framework))) {
    return [];
  }
  return [
    {
      ruleId: "v2-build-framework",
      message: `theme.json: unrecognized build.framework ${JSON.stringify(build.framework)} — expected one of ${[...V2_BUILD_FRAMEWORKS].join(", ")}`,
    },
  ];
}

function checkCompiledBuildRequirements({ build, isSourceDirGeneratedConflict }: { build: Record<string, JsonValue>; isSourceDirGeneratedConflict: (required: { sourceDir: string }) => boolean }): ThemeValidationIssue[] {
  const issues: ThemeValidationIssue[] = [];
  if (typeof build.sourceDir !== "string" || build.sourceDir.length === 0) {
    issues.push({ ruleId: "v2-build-sourcedir-required", message: "theme.json: build.sourceDir is required (non-empty) when build.source is 'compiled'" });
  } else if (isSourceDirGeneratedConflict({ sourceDir: build.sourceDir })) {
    issues.push({
      ruleId: "v2-build-sourcedir-conflict",
      message: `theme.json: build.sourceDir '${build.sourceDir}' must not name or contain a reserved generated directory`,
    });
  }
  if (!isObject(build.artifactHashes) || Object.keys(build.artifactHashes as Record<string, unknown>).length === 0) {
    issues.push({
      ruleId: "v2-build-artifacthashes-required",
      message: "theme.json: build.artifactHashes (non-empty) is required when build.source is 'compiled'",
    });
  }
  return issues;
}

function validateBuildV2({ build, isSourceDirGeneratedConflict }: { build: unknown; isSourceDirGeneratedConflict: (required: { sourceDir: string }) => boolean }, _optional = {}): ThemeValidationIssue[] {
  if (!isObject(build)) {
    return [{ ruleId: "v2-build-shape", message: "theme.json: build must be an object when present" }];
  }
  const issues: ThemeValidationIssue[] = [...checkBuildSource(build), ...checkBuildFramework(build)];
  if (build.source === "compiled") {
    issues.push(...checkCompiledBuildRequirements({ build, isSourceDirGeneratedConflict }));
  }
  return issues;
}
