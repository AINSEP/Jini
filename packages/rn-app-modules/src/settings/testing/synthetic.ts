/**
 * @file Synthetic, product-neutral settings data and the deterministic clock/id helpers a
 * preview or test binds. Nothing here reaches a network, a provider or a real tenant.
 *
 * The definition is platform-owned (`core.*`, `workspaceId: null`) with all three scope bits, so
 * one key can demonstrate the canonical four-level precedence: user > workspace > global >
 * definition default.
 */
import type { IdGenerator } from '@jini-ai/core/primitives';
import type { SettingDefinitionRecord } from '@jini-ai/core/settings';
import type { SettingsScope } from '../core/index.js';

/** Fixed synthetic time; the clock only moves when advanced. */
export const SYNTHETIC_SETTINGS_NOW = '2026-01-15T12:00:00.000Z';

/** The fixture partition: a preview app, workspace and actor that do not exist. */
export const SYNTHETIC_SETTINGS_SCOPE: SettingsScope = Object.freeze({
  appId: 'synthetic-app',
  environment: 'preview',
  workspaceId: 'synthetic-workspace',
  actorId: 'synthetic-actor',
});

/** The namespace the synthetic app mapping owns. */
export const SYNTHETIC_SETTINGS_NAMESPACE = 'core.synthetic';

/** The one synthetic key every fixture case uses. */
export const SYNTHETIC_SETTINGS_KEY = 'greeting';

/** A platform-wide string definition that allows every layer. */
export const SYNTHETIC_SETTINGS_DEFINITION: SettingDefinitionRecord = Object.freeze({
  settingId: 'synthetic-setting',
  version: 1,
  workspaceId: null,
  namespace: SYNTHETIC_SETTINGS_NAMESPACE,
  key: SYNTHETIC_SETTINGS_KEY,
  ownerKind: 'core',
  ownerId: null,
  schema: Object.freeze({ type: 'string' }),
  defaultValue: 'default',
  scopes: 7,
  secret: false,
  status: 'active',
  aliasOfNamespace: null,
  aliasOfKey: null,
  coercionTag: null,
  createdAt: SYNTHETIC_SETTINGS_NOW,
  updatedAt: SYNTHETIC_SETTINGS_NOW,
});

/** A clock a caller can move by hand. */
export interface SyntheticSettingsClock {
  nowMs(): number;
  advance(ms: number): void;
}

/** A clock starting at {@link SYNTHETIC_SETTINGS_NOW} that only moves when advanced. */
export function createSyntheticSettingsClock(required: { nowMs?: number } = {}): SyntheticSettingsClock {
  let current = required.nowMs ?? Date.parse(SYNTHETIC_SETTINGS_NOW);
  return {
    nowMs: () => current,
    advance: (ms: number) => { current += ms; },
  };
}

/** A deterministic id generator: `prefix-1`, `prefix-2`, … */
export function createSyntheticSettingsIdGenerator(required: { prefix?: string } = {}): IdGenerator {
  const prefix = required.prefix ?? 'synthetic';
  let next = 0;
  return { newId: () => `${prefix}-${++next}` };
}
