import { useCallback, useEffect, useState } from 'react';
import { useAdminThemeKit, type AdminTheme, type AdminThemeKit, type ColorSchemePreference } from '../kit.js';
import type { AdminShellAppearance, AdminThemeEnvironment, AdminThemePreferenceStorePort } from './theme-ports.js';

/** Keep effects inside the host's scope; storage reads/writes never use ambient browser state. */
export function useAdminTheme({ userId, workspace }: {
  readonly userId: string | null; readonly workspace: Readonly<Record<string, string>>;
}, { theme, themeMode, colorScheme, environment, preferenceStore, onColorSchemeChange, useThemeKit = useAdminThemeKit }: {
  readonly theme?: AdminTheme; readonly themeMode?: 'inline' | 'stylesheet';
  readonly colorScheme?: ColorSchemePreference;
  readonly environment?: AdminThemeEnvironment;
  readonly preferenceStore?: AdminThemePreferenceStorePort;
  readonly onColorSchemeChange?: (args: { readonly preference: ColorSchemePreference }) => void;
  /** The host's theme kit, read once per render; defaults to the kit the nearest `AdminKitProvider` supplies. */
  readonly useThemeKit?: () => AdminThemeKit;
} = {}): AdminShellAppearance | undefined {
  const { applyAdminTheme, resolveColorScheme } = useThemeKit();
  const scope = JSON.stringify([userId, Object.entries(workspace).sort(([a], [b]) => a.localeCompare(b))]);
  const [saved, setSaved] = useState<{ scope: string; preference: ColorSchemePreference } | null>(null);
  // Only the setter is used: bumping the revision re-renders, which re-reads the live media
  // snapshot below; explicit choices never query the OS.
  const [, setMediaRevision] = useState(0);
  const preference = colorScheme ?? (saved?.scope === scope ? saved.preference : 'system');

  useEffect(() => {
    if (!userId || !preferenceStore) { setSaved(null); return; }
    const stored = preferenceStore.read({ userId, workspace });
    setSaved(stored === 'light' || stored === 'dark' || stored === 'system' ? { scope, preference: stored } : null);
  }, [userId, workspace, scope, preferenceStore]);

  useEffect(() => {
    if (!theme) return undefined;
    if (!environment) throw new TypeError('AdminShell theme requires a themeEnvironment port');
    return applyAdminTheme({ theme }, themeMode === undefined ? environment : { ...environment, themeMode });
  }, [theme, themeMode, environment, applyAdminTheme]);

  useEffect(() => {
    if (!environment || preference !== 'system') return undefined;
    const media = environment.matchMedia('(prefers-color-scheme: dark)');
    const changed = () => setMediaRevision((revision) => revision + 1);
    media.addEventListener?.('change', changed);
    return () => media.removeEventListener?.('change', changed);
  }, [environment, preference]);

  const resolved = environment ? resolveColorScheme({ preference }, { matchMedia: environment.matchMedia }) : 'light';
  useEffect(() => {
    if (!environment) return undefined;
    const previous = environment.target.getAttribute('data-color-scheme');
    environment.target.setAttribute('data-color-scheme', resolved);
    return () => {
      if (previous === null) environment.target.removeAttribute('data-color-scheme');
      else environment.target.setAttribute('data-color-scheme', previous);
    };
  }, [environment, resolved]);

  const setPreference = useCallback(({ preference: next }: { readonly preference: ColorSchemePreference }) => {
    if (next !== 'light' && next !== 'dark' && next !== 'system') throw new TypeError('Invalid color scheme preference');
    if (userId && preferenceStore) preferenceStore.write({ userId, workspace, preference: next });
    setSaved({ scope, preference: next });
    onColorSchemeChange?.({ preference: next });
  }, [userId, preferenceStore, workspace, scope, onColorSchemeChange]);

  return environment ? { preference, resolved, setPreference } : undefined;
}
