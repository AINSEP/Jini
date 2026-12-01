import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";
import { createDictionaryTranslator } from '@jini-ai/core/text';
import { EXTERNAL_MCP_LOCALES_A } from "./external-mcp-i18n.locales-a.js";
import { EXTERNAL_MCP_LOCALES_B } from "./external-mcp-i18n.locales-b.js";
import { EXTERNAL_MCP_LOCALES_C } from "./external-mcp-i18n.locales-c.js";
/**
 * @file Operator-facing copy for the external-MCP write-tool picker (badges, failure states, and
 * the restart-drift prompt) — `ADS-memory/reports/pipeline/external-mcp-write-tools/
 * implementation-outline.md` §3.2–§3.4, Phase 2C. New keys only: this codebase treats an admin
 * copy string as its own i18n key (`dictionary-translator.ts`'s `featureDict[locale]?.[key] ??
 * COMMON_I18N[locale]?.[key] ?? key`), so editing an EXISTING string's literal text in place would
 * silently revert it to English in every locale below instead of updating a translation — that is
 * why this file only ever gains new entries. Consumed by the (not-yet-built) `ExternalMcpToolPicker`
 * and `ExternalMcpSettingsPanel` — see the outline's File Map, Phase 4.
 *
 * Two entries are parameterized (`interpolate()` + `{token}`, per `Jini packages/ui/src/features/i18n/template-i18n.ts`) rather
 * than flat: the empty-allowlist count and the live/saved drift line, both of which carry a runtime
 * number or name list that can't be baked into a dictionary key.
 *
 * Copy discipline carried over from the outline verbatim (§3.2, called out as load-bearing there
 * and in the Phase 2C dispatch): the "hints absent" badge must never read as "read-only" or imply
 * safety. Absent hints mean the remote server said nothing about a tool — and a tool with no
 * annotations is admitted and writes TODAY, with no operator override in the current admission
 * gate (`mcp-federation/trust.ts`'s `refusalForRemoteToolHints`, which only demotes on an explicit
 * `=== true` / `=== false` hint). The badge text below states that plainly instead of dressing
 * silence as safety.
 *
 * `allowlist` and the host's product name are kept as untranslated technical/product terms across every locale,
 * matching the host's `settings-capabilities-i18n.ts` keeping `backend` un-translated —
 * there is no established localized term for either in this codebase's existing dictionaries.
 *
 * The product name is host copy (K3): every key and translation that names it carries the
 * `{productName}` token instead, and the consumer fills it through the `vars` it already passes to
 * `interpolate()` (an admissions row's `messageVars`, a picker row's lock sentence). Five keys carry it;
 * an unfilled token renders literally, so a host that forgets it is visible rather than silently
 * naming another product.
 *
 * Split for the 500-line limit: the 21 locale blocks live in `external-mcp-i18n.locales-a/-b/-c.ts`;
 * each locale block contains its complete named copy, including Connect and saved choices.
 */

/** All 21 locales, in the original order; locale keys are disjoint, so the spread order is the old literal order. */
const EXTERNAL_MCP_DICT: Record<string, Record<string, string>> = { ...EXTERNAL_MCP_LOCALES_A, ...EXTERNAL_MCP_LOCALES_B, ...EXTERNAL_MCP_LOCALES_C };

/** Bound translator — call as `t(locale, "<exact English copy>")`. Falls back to `ADMIN_COMMON_I18N`,
 *  then to the English key itself, per `dictionary-translator.ts`. */
export const t = createDictionaryTranslator({ featureDictionary: EXTERNAL_MCP_DICT }, { commonDictionary: ADMIN_COMMON_I18N });
