import type { ToolDescriptor, ToolHandler, ToolPolicy, ToolRegistration } from '@jini-ai/core';
import { asRecord } from '../manifest.js';
import type { AppearanceService } from './index.js';
import { refuse } from './storage.js';

const empty = { type: 'object', additionalProperties: false } as const;
const string = { type: 'string' } as const;
const removeInput = { ...empty, required: ['id'], properties: { id: { ...string, minLength: 1 } } } as const;
const settings = { ...empty, properties: { theme: string, mode: { enum: ['light', 'dark', 'system'] },
  font: string, rememberThemeOverrides: { type: 'boolean' }, resetThemeOverrides: { type: 'boolean' }, schemeAccents: { ...empty, required: ['light', 'dark'], properties: { light: string, dark: string } }, accent: { oneOf: [
    { type: ['string', 'null'] }, { ...empty, required: ['light', 'dark'], properties: { light: string, dark: string } },
  ] } } } as const;
const tokenPatch = { ...empty, required: ['themeId', 'tokens'], properties: {
  themeId: string, mode: { enum: ['light', 'dark'] },
  tokens: { oneOf: [{ type: 'object', additionalProperties: { type: ['string', 'null'] } }, { type: 'null' }] },
}, if: { properties: { tokens: { type: 'object' } } }, then: { required: ['mode'] }, else: { not: { required: ['mode'] } } } as const;
const tokenReset = { ...empty, required: ['themeId', 'mode', 'reset'], properties: {
  themeId: string, mode: { enum: ['light', 'dark'] }, reset: { const: true },
} } as const;
const importInput = { ...empty, properties: { name: string, css: string, package: {
  ...empty, required: ['manifest', 'css'], properties: {
    manifest: { type: 'object' }, css: string, fonts: { type: 'object', additionalProperties: string },
    images: { type: 'object', additionalProperties: string },
  },
} }, anyOf: [{ required: ['css'] }, { required: ['package'] }] } as const;

type ToolDefinition = { descriptor: ToolDescriptor; handler: ToolHandler };

function appearanceInput(input: unknown): Record<string, unknown> {
  return asRecord(input) ?? refuse('Appearance input must be an object.');
}

function definitions(appearance: AppearanceService): ToolDefinition[] {
  return [...appearanceSettingsTools(appearance), ...themeTransferTools(appearance), removeThemeTool(appearance)];
}

function appearanceSettingsTools(appearance: AppearanceService): ToolDefinition[] {
  return [
    { descriptor: {
      id: 'appearance.get',
      purpose: 'Read current appearance settings and list available themes.',
      description:
        'Read appearance settings and list available themes.\n' +
        'Use when: You need the active theme, color mode, font or accent color, or saved token overrides, or the list of built-in and imported theme IDs before changing or exporting appearance.\n' +
        'Don\'t use when: You want to change theme, mode, font or accent — use appearance.set instead. To export the active theme\'s CSS and fonts, use appearance.export; to add a theme, use appearance.import; to remove an imported theme, use appearance.remove.\n' +
        'Arguments: None. Pass {} or omit input.\n' +
        'Returns: AppearanceState ({ theme, mode, font, accent, imported, themes, tokenOverrides }), where themes lists each built-in and imported theme card (id, name, builtIn, optional description and preview).\n' +
        'Side effects: None — read-only; reads stored appearance settings without modifying files.\n' +
        'Fails when: The underlying appearance store fails to read settings (the store error propagates).',
      metadata: {
        search: {
          keywords: 'theme appearance color mode font accent list themes look',
          queries: ['What theme and color mode am I using?', 'Show me the available themes.'],
        },
      },
      readOnly: true, sideEffects: 'none', inputSchema: empty,
    },
      handler: () => appearance.get() },
    { descriptor: {
      id: 'appearance.set',
      purpose: 'Update appearance settings or save and reset per-mode theme tokens.',
      description:
        'Set theme, color mode, font or accent. Set rememberThemeOverrides to toggle separate font and accent overrides, or resetThemeOverrides to reset them for the selected theme.\n' +
        'Use when: The user wants to switch themes, change between light/dark/system mode, pick an allowed font, set or reset the accent color, or tweak tokens such as --shell-opacity, --shell-radius or --r-control.\n' +
        'Don\'t use when: You need to see available theme IDs first — use appearance.get instead. To install new CSS or a theme package, use appearance.import; to download the active theme, use appearance.export.\n' +
        'Arguments: Optional theme (a built-in or imported theme id from appearance.get), mode (light, dark or system), font (theme or an allowed host font choice id) and accent (hex color such as #c6de4a, a pair of light and dark hex colors, or null to reset). rememberThemeOverrides (boolean) controls whether font and accent follow the theme. resetThemeOverrides (true) restores both theme defaults; omit font and accent when resetting. For a token patch, send only themeId, mode (light or dark), and tokens (CSS values keyed by --token; use null for a token to reset it). To reset the theme’s tokens in both modes, send themeId, mode and reset: true.\n' +
        'Returns: Updated AppearanceState including saved tokenOverrides. Editing tokens keeps the active theme and display mode.\n' +
        'Side effects: Persists the updated install-local appearance settings to appearance.json. Does not import or delete themes.\n' +
        'Fails when: Throws ToolInputError with code package-invalid (invalid input shape), theme-not-found (unknown theme id), mode-invalid (invalid mode), css-invalid (invalid token names or values, or the token budget is exceeded), font-not-available (disallowed font id) or accent-invalid (invalid hex color); aborts or storage write errors propagate.',
      metadata: {
        approval: { class: 'edit', confirmation: 'direct' },
        search: {
          keywords: 'set theme dark mode light mode accent color font appearance token transparency opacity rounder radius tweak reset',
          queries: ['Switch the app to dark mode.', 'Change the accent color to blue or reset it.', 'Make this dark theme more see-through.', 'Reset the custom token values for this theme.'],
        },
      },
      readOnly: false, sideEffects: 'mutates-durable-state', inputSchema: { oneOf: [settings, tokenPatch, tokenReset] },
    },
      handler: ctx => appearance.set(appearanceInput(ctx.input), { signal: ctx.signal }) },
  ];
}

function themeTransferTools(appearance: AppearanceService): ToolDefinition[] {
  return [
    { descriptor: {
      id: 'appearance.export',
      purpose: 'Export the active theme manifest, composed CSS and base64 fonts.',
      description:
        'Export the active theme with manifest, CSS and base64 font files.\n' +
        'Use when: The user wants a portable copy of the currently active theme, including its manifest, composed CSS and embedded font files.\n' +
        'Don\'t use when: You only want the current settings or theme list — use appearance.get instead. To import a theme package or CSS layer, use appearance.import.\n' +
        'Arguments: None. Pass {} or omit input.\n' +
        'Returns: ExportedTheme ({ manifest, css, fonts }), where fonts maps font file paths to base64 strings (empty object for built-in themes without custom fonts).\n' +
        'Side effects: None — read-only; reads and composes the active theme without changing stored settings.\n' +
        'Fails when: Throws ToolInputError with code theme-not-found (no built-in base theme available) export-too-large (composed CSS exceeds the host byte limit), or stored-font-invalid (a stored font is missing or is not valid WOFF2). Storage read errors propagate.',
      metadata: {
        search: {
          keywords: 'export theme css manifest fonts download backup theme',
          queries: ['Export my current theme so I can save it.', 'Give me the CSS and manifest for my active look.'],
        },
      },
      readOnly: true, sideEffects: 'none', inputSchema: empty,
    },
      handler: () => appearance.exportActive() },
    { descriptor: {
      id: 'appearance.import',
      purpose: 'Import and activate a custom theme package or token-only CSS layer.',
      description:
        'Import and activate a package or a token-only theme.css layer.\n' +
        'Use when: The user supplies custom theme CSS or a theme package (manifest, css and optional fonts) to install and activate.\n' +
        'Don\'t use when: You want to switch to an already-available theme — use appearance.set instead. To inspect existing themes, use appearance.get; to export the active theme, use appearance.export.\n' +
        'Arguments: Provide either css (token-only CSS string, with optional name up to 60 characters) or package ({ manifest, css, fonts? } where fonts maps file paths to base64 strings).\n' +
        'Returns: Updated AppearanceState ({ theme, mode, font, accent, imported, themes }) with the newly imported theme active.\n' +
        'Side effects: Persists any uploaded font files, adds the new custom theme to imported themes, and sets it as the active theme in appearance.json (rolling back uploaded fonts if saving fails). Never removes existing themes.\n' +
        'Fails when: Throws ToolInputError with code package-invalid (non-object input or invalid package/manifest/fonts), theme-limit (maximum imported themes already reached), theme-name-taken (the host requires unique names and this one is used), css-invalid (pasted CSS fails validation), font-invalid (unreadable base64), or font-too-large (file or total font data exceeds the limit). Aborts or storage write errors propagate.',
      metadata: {
        search: {
          keywords: 'import theme custom css upload theme install theme package',
          queries: ['Install this custom theme CSS for me.', 'Import a new theme package and switch to it.'],
        },
      },
      readOnly: false, sideEffects: 'mutates-durable-state', inputSchema: importInput,
    },
      handler: ctx => appearance.importTheme(appearanceInput(ctx.input), { signal: ctx.signal }) },
  ];
}

function removeThemeTool(appearance: AppearanceService): ToolDefinition {
  return {
    descriptor: {
      id: 'appearance.remove',
      purpose: 'Delete one imported theme after the user approves the removal.',
      description:
        'Remove one imported theme and its saved assets.\n' +
        'Use when: The user wants to delete an imported theme from their appearance settings.\n' +
        'Don\'t use when: The user only wants to switch to another theme. Use appearance.set instead. Built-in themes cannot be removed.\n' +
        'Arguments: Pass id, an imported theme ID returned by appearance.get.\n' +
        'Returns: Updated AppearanceState. When the active theme is removed, its built-in base becomes active.\n' +
        'Side effects: After approval, deletes the imported theme, its saved overrides, and any font or backdrop files it owns.\n' +
        'Fails when: The ID is invalid, the imported theme is missing, approval is declined, or storage cannot commit the removal.',
      metadata: {
        title: 'Remove imported theme',
        summary: 'This deletes the imported theme and the custom fonts and backdrops it owns.',
        actionVerb: 'Remove',
        approval: { class: 'delete', confirmation: 'policy' },
        search: {
          keywords: 'remove delete imported custom theme appearance',
          queries: ['Delete an imported theme.', 'Remove a custom theme I no longer use.'],
        },
        prerequisiteRead: 'appearance.get',
      },
      readOnly: false, sideEffects: 'deletes-durable-state', requiresConfirmation: true, inputSchema: removeInput,
    },
    handler: ctx => {
      const { id, ...extra } = appearanceInput(ctx.input);
      if (typeof id !== 'string' || !id.trim() || Object.keys(extra).length) {
        return refuse('Pass only the ID of an imported theme listed by appearance.get.');
      }
      return appearance.remove({ id }, { signal: ctx.signal });
    },
  };
}

/**
 * The original registration boundary:
 * Ready for registry.register. Set and import write only install-local appearance state
 * under the same host policy. Removing a theme is an owner action, not a tool.
 *
 * The removal tool keeps that decision with the owner through the executor's delete approval.
 */
export function createAppearanceToolRegistrations({ appearance, policy }: {
  appearance: AppearanceService; policy: ToolPolicy;
}): ToolRegistration[] {
  return definitions(appearance).map(({ descriptor, handler }) => ({ descriptor, handler, policy }));
}
