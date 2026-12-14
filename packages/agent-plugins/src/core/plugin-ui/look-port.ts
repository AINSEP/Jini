/**
 * @file The host port for plugin UI looks: read a saved look, write a new one.
 *
 * The port owns persistence and broadcasting; plugin UI only names the request and the principal
 * scope. `get` seeds `createPluginUiLookController({ looks })`, and `set` is what
 * `plugin_ui_set_look` awaits when the host passes `{ port }` instead of `{ setLook }`.
 */
import type { PluginUiLook } from './layers.js';

export interface PluginLookPort {
  /** The saved look for one plugin and principal, or undefined when none is stored. */
  get(
    required: { pluginId: string },
    optional: { principalId: string; signal: AbortSignal },
  ): PluginUiLook | undefined | Promise<PluginUiLook | undefined>;
  /** Persist the look for one plugin and principal, then broadcast it to open pages. */
  set(
    required: { pluginId: string; look: PluginUiLook },
    optional: { principalId: string; signal: AbortSignal },
  ): void | Promise<void>;
}
