/**
 * @file The one pre-ledger policy gate: app allowlist, authoritative kill switch, host mapping
 * and tenant agreement.
 *
 * It runs on EVERY operation before any authorization is consulted. That ordering is the point:
 * a closed switch or a superseded policy must never be bypassed by a decision made while the app
 * was still open.
 *
 * Every answer is required to be the literal boolean `true`. A host that accidentally returns a
 * Promise, a non-empty string or throws has not granted access, and is treated as a refusal.
 */
import type { SettingsAppPolicy, SettingsHostBinding, SettingsScope } from './contracts.js';
import {
  SettingsAppNotAllowedError, SettingsCrossTenantError, SettingsHostMappingError, SettingsKillSwitchClosedError,
} from './errors.js';

/**
 * Reads one policy answer. A throw is not an allow, so it becomes `undefined` and every caller's
 * strict comparison refuses it.
 *
 * @complexity O(1).
 */
function policyAnswer<T>(required: { read: () => T }): T | undefined {
  try {
    return required.read();
  } catch {
    return undefined;
  }
}

/**
 * Applies the host policy and returns the binding every call uses.
 *
 * @throws {SettingsAppNotAllowedError} when the app is not served here.
 * @throws {SettingsKillSwitchClosedError} when the authoritative switch is closed.
 * @throws {SettingsHostMappingError} when app+environment has no workspace/namespace.
 * @throws {SettingsCrossTenantError} when the client names another workspace than the mapping.
 * @complexity O(1).
 */
export function checkSettingsPolicy(required: { policy: SettingsAppPolicy; scope: SettingsScope }): SettingsHostBinding {
  const { policy, scope } = required;
  if (policyAnswer({ read: () => policy.isAppAllowed({ appId: scope.appId }) }) !== true) {
    throw new SettingsAppNotAllowedError({ appId: scope.appId });
  }
  if (policyAnswer({ read: () => policy.killSwitch.isOpen({ appId: scope.appId, environment: scope.environment }) }) !== true) {
    throw new SettingsKillSwitchClosedError({ appId: scope.appId, environment: scope.environment });
  }
  const binding = policyAnswer({ read: () => policy.resolveHost({ appId: scope.appId, environment: scope.environment }) });
  if (!binding || typeof binding.namespace !== 'string' || binding.namespace.trim().length === 0
    || typeof binding.workspaceId !== 'string' || binding.workspaceId.trim().length === 0) {
    throw new SettingsHostMappingError({ appId: scope.appId, environment: scope.environment });
  }
  if (binding.workspaceId !== scope.workspaceId) throw new SettingsCrossTenantError();
  return Object.freeze({ workspaceId: binding.workspaceId, namespace: binding.namespace.trim() });
}
