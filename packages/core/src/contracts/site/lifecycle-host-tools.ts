/**
 * @file The provider-status tool's row and port shapes, and the host plugin-maturity vocabulary,
 * as types only.
 *
 * Shared declaration owner for `@jini-ai/agent-plugins/lifecycle/host-tools`, which retains
 * the runtime tools, maturity decoder and established public type exports.
 */
import type { ToolExecutionContext } from '../../tool-registry.js';
import type { PluginProviderSettingField } from '../plugin-sdk.js';
import type { ProviderKeyUsage } from './plugins-host.js';

/** @agent-note This projection contains manifest display metadata only. The host must never put saved setting values in it. */
export interface ProviderSettingFieldProjection extends Pick<PluginProviderSettingField,
  'name' | 'label' | 'secret' | 'required' | 'requiredUnless' | 'requiredWhen' | 'hint' | 'default' | 'options' | 'allowCustom'
> {}

/** One provider plugin's status row; the composition root fills it from discovery, activation and the settings store. */
export interface ProviderStatusRow extends ProviderKeyUsage {
  readonly pluginId: string;
  /** Manifest declarations only; never saved values. */
  readonly fields?: readonly ProviderSettingFieldProjection[];
  readonly settingsCard?: { readonly tool: string; readonly input: { readonly kind: "provider-settings"; readonly target: string } };
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly missing: readonly string[];
  readonly appliesAt: "now" | "restart" | "failed";
  readonly unreadable?: true;
  readonly quarantine?: string;
}

export interface ProviderStatusPorts {
  /** Every discovered plugin that declares provider settings; presence only. */
  readonly list: (required: Record<string, never>) => Promise<readonly ProviderStatusRow[]>;
  readonly authorize: (ctx: ToolExecutionContext) => Promise<void>;
}

/** Host metadata; absence keeps the plugin's normal presentation and behavior. */
export type PluginMaturity = 'untested' | 'soon';
