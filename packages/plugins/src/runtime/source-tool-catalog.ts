import type { AgentToolDefinition } from '@jini-ai/core';
import type { PluginHostCopy } from "./plugin-host-copy.js";
import { pluginSourceToolIds } from "./plugin-tool-ids.js";

const MUTATES_DURABLE_STATE = "mutates-durable-state" as const;

const ENABLE_PLUGIN_PERMISSION = "admin.plugins.enable" as const;

const id = { type: 'string', pattern: '^[a-z0-9-]+$', minLength: 1, maxLength: 50, description: 'Site plugin id; not an Agent Plugin id.' };

const file = { type: 'string', minLength: 1, description: 'Path relative to this plugin draft, e.g. server/index.mjs. Absolute paths, .. and links are refused.' };

const text = { type: 'string' };

function schema({ properties, required }: { properties: Record<string, unknown>; required: string[] }, _optional = {}): Readonly<Record<string, unknown>> {
  return { type: 'object', additionalProperties: false, properties: { id, ...properties }, required: ['id', ...required] };
}

function draftAccessTools(): AgentToolDefinition[] {
  return [
    {
      name: pluginSourceToolIds.create,
      purpose: 'Scaffold a new site-local tier-3 plugin draft with manifest, server entry, and README.',
      description: `Creates a minimal valid site-local tier-3 plugin draft containing a manifest, server/index.mjs entry, and README.md.
Use when: Starting a brand-new site-local plugin from scratch (filters, content types/fields, sdk.routes.add under /api/p/<plugin-id>, sdk.tools.add as p_<normalized_id>__<name>, or sdk.widgets.add SSR partials). Declare each one in the manifest: sdk.routes.add needs capability http.route.register and contributes.routes (routes mount at /api/p/<plugin-id><path> with public, member, or admin access); sdk.tools.add needs tools.register and contributes.tools; sdk.widgets.add needs render.contribute and contributes.widgets.
Don't use when: Opening an already-installed site plugin for edits — use plugin_source_open instead; writing files in an open draft — use plugin_source_write instead; installing an external plugin archive — use plugins_install instead.
Arguments: id is a lowercase site plugin id (^[a-z0-9-]+$, 1-50 chars; not an Agent Plugin id). name is a non-empty display name and description is README text (combined name and description must not exceed 64 KiB).
Returns: { created } — true when a new draft was scaffolded or opened from an existing install, false when an existing draft was retained without overwrite.
Side effects: Creates draft files under the site plugin drafts directory; retains existing drafts and does not install, enable, or run plugin code.
Fails when: Caller lacks admin.plugins.enable permission, site has no plugin directory (ToolInputError), or PluginSourceError: PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_BUSY, PLUGIN_SOURCE_INPUT_INVALID, PLUGIN_SOURCE_TOO_LARGE, PLUGIN_MANIFEST_INVALID, PLUGIN_SOURCE_VERSION_INVALID.
Keywords: create plugin, scaffold site plugin, new plugin draft. Examples: "Make a new custom plugin for my site." "Start a plugin draft to add a custom endpoint."`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: ENABLE_PLUGIN_PERMISSION },
      inputSchema: schema({ properties: { name: text, description: text }, required: ['name', 'description'] }),
    },
    {
      name: pluginSourceToolIds.open,
      purpose: 'Open an editable draft copied from a site plugin’s latest installed version.',
      description: `Creates a mutable working draft from a site-local plugin’s latest installed version, preserving any existing unsealed draft edits.
Use when: Inspecting or modifying an already-installed site-local plugin before making edits and sealing a new version.
Don't use when: Creating a brand-new site plugin that has never been installed — use plugin_source_create instead; viewing installed plugin metadata — use plugins_list instead.
Arguments: id is the lowercase site plugin id (^[a-z0-9-]+$, 1-50 chars) from plugins_list; not an Agent Plugin id.
Returns: { created } — true when a draft was copied from the latest installed version, false when an existing unsealed draft was already present and kept intact.
Side effects: Copies the latest installed version into the drafts directory if no draft exists; never overwrites an existing draft or modifies installed versions.
Fails when: Caller lacks admin.plugins.enable permission, site has no plugin directory (ToolInputError), or PluginSourceError: PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_NOT_INSTALLED, PLUGIN_SOURCE_VERSION_INVALID, PLUGIN_SOURCE_BUSY.
Keywords: open plugin source, edit installed plugin, plugin working copy. Examples: "Open my custom plugin so we can edit its code." "Let me modify the installed site plugin."`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: ENABLE_PLUGIN_PERMISSION },
      inputSchema: schema({ properties: {}, required: [] }),
    },
    {
      name: pluginSourceToolIds.list,
      purpose: 'List all file paths and byte sizes in an opened site plugin draft.',
      description: `Lists every relative file path and byte size inside an opened site-local plugin draft.
Use when: Exploring a plugin draft's files before reading, editing, or deleting them, instead of guessing filenames.
Don't use when: Reading a file's contents — use plugin_source_read instead; listing installed plugins across the site — use plugins_list instead.
Arguments: id is the lowercase site plugin id whose draft has already been created with plugin_source_create or opened with plugin_source_open.
Returns: { files } where each entry is { path, bytes }. Pass path directly to plugin_source_read, plugin_source_write, plugin_source_edit, or plugin_source_delete.
Side effects: None; read-only inspection of the draft directory.
Fails when: Caller lacks admin.plugins.read permission, site has no plugin directory (ToolInputError), or PluginSourceError: PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_BUSY.
Keywords: list plugin files, inspect plugin draft, draft directory. Examples: "What files are inside my plugin draft?" "Show me the source files for this site plugin."`,
      sideEffects: 'none',
      authorization: { permission: 'admin.plugins.read' },
      inputSchema: schema({ properties: {}, required: [] }),
    },
    {
      name: pluginSourceToolIds.read,
      purpose: 'Read the UTF-8 text, size, and digest of one file in a site plugin draft.',
      description: `Reads one file from an opened site-local plugin draft as UTF-8 text, up to 1 MiB.
Use when: Inspecting a draft manifest, server entry, or helper file before calling plugin_source_edit or verifying code before plugin_source_seal.
Don't use when: Listing available draft filenames — use plugin_source_list instead; modifying draft text — use plugin_source_edit or plugin_source_write instead.
Arguments: id is the site plugin id. path is a draft-relative file path (e.g. server/index.mjs) from plugin_source_list; absolute paths, .., backslashes, NUL bytes, and links are rejected.
Returns: { content, bytes, digest } — the file text, byte length, and content digest.
Side effects: None; read-only access to the draft file.
Fails when: Caller lacks admin.plugins.read permission, site has no plugin directory (ToolInputError), or PluginSourceError: PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_FILE_MISSING, PLUGIN_SOURCE_BUSY.
Keywords: read plugin file, view plugin code, inspect plugin manifest. Examples: "Show me the code in server/index.mjs for my plugin." "Read my plugin draft's manifest."`,
      sideEffects: 'none',
      authorization: { permission: 'admin.plugins.read' },
      inputSchema: schema({ properties: { path: file }, required: ['path'] }),
    },
  ];
}

function draftFileEditTools(): AgentToolDefinition[] {
  return [
    {
      name: pluginSourceToolIds.write,
      purpose: 'Create or overwrite one text file in a site plugin draft.',
      description: `Atomically creates or overwrites one UTF-8 text file in an opened site-local plugin draft.
Use when: Adding a new file to a plugin draft or replacing an entire file's contents (up to 1 MiB per file; 8 MiB and 512 entries per draft). Every route, tool, and widget registration must match the manifest declaration. Declare each one in the manifest: sdk.routes.add needs capability http.route.register and contributes.routes (routes mount at /api/p/<plugin-id><path> with public, member, or admin access); sdk.tools.add needs tools.register and contributes.tools; sdk.widgets.add needs render.contribute and contributes.widgets.
Don't use when: Making a small targeted change to an existing file — use plugin_source_edit instead; removing a file — use plugin_source_delete instead; installing the draft — use plugin_source_seal instead.
Arguments: id is the site plugin id. path is a draft-relative path (not a directory, absolute path, .., or link). content is the full UTF-8 string to write.
Returns: { bytesWritten } — the number of UTF-8 bytes written.
Side effects: Writes or replaces one file in the mutable draft; live installed bytes remain immutable and drafts never execute until sealed and enabled.
Fails when: Caller lacks admin.plugins.enable permission, site has no plugin directory or non-string field (ToolInputError), or PluginSourceError: PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_INPUT_INVALID, PLUGIN_SOURCE_TOO_LARGE, PLUGIN_SOURCE_BUSY.
Keywords: write plugin file, save plugin code, create draft file. Examples: "Add a new helper file to my plugin draft." "Overwrite my plugin's manifest with the updated version."`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: ENABLE_PLUGIN_PERMISSION },
      inputSchema: schema({ properties: { path: file, content: text }, required: ['path', 'content'] }),
    },
    {
      name: pluginSourceToolIds.edit,
      purpose: 'Replace exact literal text in one existing site plugin draft file.',
      description: `Replaces an exact literal occurrence of oldString with newString in an existing site-local plugin draft file.
Use when: Applying a targeted code or manifest edit to an existing draft file after reading it with plugin_source_read.
Don't use when: Creating a new file or replacing the whole file — use plugin_source_write instead; deleting a file — use plugin_source_delete instead.
Arguments: id is the site plugin id. path is a draft-relative file path. oldString is the non-empty exact text to match. newString is the literal replacement text. Optional replaceAll (boolean, default false) allows replacing multiple matches instead of requiring a single match.
Returns: { bytesWritten, replacements } — updated file byte length and how many occurrences were replaced.
Side effects: Atomically updates the draft file when matching succeeds; writes nothing on mismatch and never alters installed plugin versions.
Fails when: Caller lacks admin.plugins.enable permission, non-boolean replaceAll or missing plugin directory (ToolInputError), or PluginSourceError: PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_FILE_MISSING, PLUGIN_SOURCE_INPUT_INVALID, PLUGIN_SOURCE_EDIT_MISMATCH, PLUGIN_SOURCE_TOO_LARGE, PLUGIN_SOURCE_BUSY.
Keywords: edit plugin code, patch plugin file, update plugin draft. Examples: "Fix the route handler in my plugin's server/index.mjs." "Update the version number in my plugin draft."`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: ENABLE_PLUGIN_PERMISSION },
      inputSchema: schema({ properties: { path: file, oldString: { type: 'string', minLength: 1 }, newString: text, replaceAll: { type: 'boolean' } }, required: ['path', 'oldString', 'newString'] }),
    },
    {
      name: pluginSourceToolIds.delete,
      purpose: 'Permanently delete one file from a site plugin draft after human confirmation.',
      description: `Permanently deletes a single file from an opened site-local plugin draft after human confirmation against the file's pinned digest.
Use when: Removing an unwanted file from a site plugin draft before sealing.
Don't use when: Uninstalling an installed plugin — use plugins_uninstall instead; modifying or emptying a file — use plugin_source_write or plugin_source_edit instead.
Arguments: id is the site plugin id. path is the draft-relative path of an existing file from plugin_source_list.
Returns: { deleted: true } when confirmed and removed, or the confirmation handler's declined/expired/abandoned result if not confirmed.
Side effects: Permanently unlinks the draft file after approval; leaves all installed plugin versions untouched.
Fails when: Caller lacks admin.plugins.enable permission, site has no plugin directory (ToolInputError), or PluginSourceError: PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_FILE_MISSING, PLUGIN_SOURCE_CHANGED (file changed while awaiting approval), PLUGIN_SOURCE_BUSY.
Keywords: delete plugin draft file, remove file from plugin, unlink draft file. Examples: "Delete the unused helper file from my plugin draft." "Remove that old file from the plugin working copy."`,
      sideEffects: 'deletes-durable-state',
      authorization: { permission: ENABLE_PLUGIN_PERMISSION },
      inputSchema: schema({ properties: { path: file }, required: ['path'] }),
    },
  ];
}

function draftReleaseTools(copy: PluginHostCopy): AgentToolDefinition[] {
  return [
    {
      name: pluginSourceToolIds.seal,
      purpose: 'Validate, version, install, and reload a site-local plugin draft.',
      description: `Validates a site-local plugin draft manifest, computes file integrity hashes, installs an immutable version, and reloads it if enabled.
Use when: Publishing finished draft edits into an installed site-local plugin release on a host that permits local installation. On configured hosted deployments, hosted installs require ${copy.localInstallEnv}=1. Every sdk.routes.add, sdk.tools.add, and sdk.widgets.add registration must match the manifest declaration.
Don't use when: Turning an installed plugin on or off — use plugins_set_enabled (family 'site-runtime') instead; reverting to the previous installed version — use plugin_source_rollback instead; still editing files — use plugin_source_write or plugin_source_edit instead.
Arguments: id is the site plugin id of an existing draft. Keeps a manifest version strictly higher than the latest install, or automatically bumps the latest installed patch version.
Returns: { installed: true, plugin, reloaded, reloadError?, reloadErrorId? }. Always inspect reloaded and reloadError (e.g. PLUGIN_EXPORT_INVALID or PLUGIN_SETUP_FAILED); initially disabled plugins stay OFF with reloaded: false.
Side effects: Installs an immutable tier-3 plugin release (full server access; sandboxing deferred), records provenance, reloads enabled code in-process, and prunes retired versions after the reload attempt returns without throwing; does not enable a disabled plugin.
Fails when: Caller lacks admin.plugins.enable permission, site has no plugin directory (ToolInputError), PluginInstallError, or PluginSourceError: PLUGIN_LOCAL_INSTALL_DISABLED, PLUGIN_MANIFEST_INVALID, PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_VERSION_INVALID, PLUGIN_SOURCE_BUSY.
Keywords: publish plugin draft, install custom plugin, seal plugin version. Examples: "Build and install my plugin changes." "Publish the site plugin draft I just edited."`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: ENABLE_PLUGIN_PERMISSION },
      inputSchema: schema({ properties: {}, required: [] }),
    },
    {
      name: pluginSourceToolIds.rollback,
      purpose: 'Reinstall a site plugin’s previous release as a new patch version.',
      description: `Reinstalls a site-local plugin’s previous installed version as a new patch release through the standard seal, install, and reload path.
Use when: Reverting a broken or unwanted site-local plugin release to the immediately preceding installed version without losing your unsealed draft.
Don't use when: Publishing edits from the current draft — use plugin_source_seal instead; re-enabling a quarantined or disabled plugin after rollback — use plugins_set_enabled (family 'site-runtime') instead; removing the plugin — use plugins_uninstall instead.
Arguments: id is the lowercase site plugin id that has at least two installed versions.
Returns: { installed: true, plugin, reloaded, rollbackFrom, reloadError?, reloadErrorId? }. Check reloaded and reloadError; if a prior failure quarantined the plugin, enable it afterward with plugins_set_enabled.
Side effects: Publishes a new patch version from the previous release's bytes, reloads enabled code, and prunes retired versions after the reload attempt returns without throwing, and preserves any unsealed draft.
Fails when: Caller lacks admin.plugins.enable permission, site has no plugin directory (ToolInputError), PluginInstallError, or PluginSourceError: PLUGIN_SOURCE_NO_ROLLBACK, PLUGIN_LOCAL_INSTALL_DISABLED, PLUGIN_MANIFEST_INVALID, PLUGIN_SOURCE_PATH_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_SOURCE_DRAFT_MISSING, PLUGIN_SOURCE_VERSION_INVALID, PLUGIN_SOURCE_BUSY.
Keywords: rollback plugin, revert plugin version, undo plugin update. Examples: "Roll back my custom plugin to the last working version." "Undo the latest site plugin update."`,
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: ENABLE_PLUGIN_PERMISSION },
      inputSchema: schema({ properties: {}, required: [] }),
    },
  ];
}

/** Static contract consumed by the model and the domain registration contract suite. */
export function createPluginSourceAgentToolCatalog({ copy }: { copy: PluginHostCopy }, _optional = {}): AgentToolDefinition[] {
  return [...draftAccessTools(), ...draftFileEditTools(), ...draftReleaseTools(copy)];
}
