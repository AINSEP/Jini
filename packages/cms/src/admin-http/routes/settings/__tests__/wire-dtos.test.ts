import { describe, expect, it } from "vitest";
import type { JsonRouteSpec } from "@jini-ai/core/contracts/server";
import type {
  AdminSettingClearedDto, AdminSettingsListDto, AdminSettingsRegisterDefinitionsDto, AdminSettingsResetDto, AdminSettingValueDto,
} from "@jini-ai/core/contracts/site/cms-settings";
import type { EffectiveSettingRow, SettingScope } from "@jini-ai/core/settings";

import type { settingsClearRoute } from "../clear.js";
import type { settingsGetEffectiveRoute } from "../get-effective.js";
import type { SettingsDefinitionSummary, settingsListDefinitionsRoute } from "../list-definitions.js";
import type { settingsRegisterDefinitionsRoute } from "../register-definitions.js";
import type { settingsResetRoute } from "../reset.js";
import type { settingsSetRoute } from "../set.js";

/**
 * @file rv1123e K1 migration: the settings wire DTOs are declared once in neutral Core (the admin
 * client consumes the same declarations); each spec answers exactly them. The explicit scope
 * literals pin the shared vocabulary independently of its alias.
 */
/** Mutual assignability, checked by the compiler: `true` only when each side accepts the other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** The body type a spec's `handle` resolves to (its `Output` parameter). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- only the Output slot is inferred
type OutputOf<S> = S extends JsonRouteSpec<any, infer O, any, any> ? O : never;

describe("settings wire DTOs", () => {
  it("keeps the wire scope identical to the settings domain and the three supported literals", () => {
    const parity: [Same<SettingScope, AdminSettingValueDto["scope"]>, Same<AdminSettingValueDto["scope"], "global" | "workspace" | "user">] = [true, true];
    expect(parity).toEqual([true, true]);
  });

  it("types every settings spec's answer as the Core DTO", () => {
    const parity: [
      Same<OutputOf<typeof settingsSetRoute>, AdminSettingValueDto>,
      Same<OutputOf<typeof settingsClearRoute>, AdminSettingClearedDto>,
      Same<OutputOf<typeof settingsResetRoute>, AdminSettingsResetDto>,
      Same<OutputOf<typeof settingsRegisterDefinitionsRoute>, AdminSettingsRegisterDefinitionsDto>,
      Same<OutputOf<typeof settingsGetEffectiveRoute>, AdminSettingsListDto<EffectiveSettingRow>>,
      Same<OutputOf<typeof settingsListDefinitionsRoute>, AdminSettingsListDto<SettingsDefinitionSummary>>,
    ] = [true, true, true, true, true, true];
    expect(parity).toEqual([true, true, true, true, true, true]);
  });
});
