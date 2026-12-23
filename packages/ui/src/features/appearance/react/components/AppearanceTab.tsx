import { useLayoutEffect } from 'react';
import type { CSSProperties } from 'react';
import {
  agentHandleProps,
  agentSubHandle,
  buildAgentListHandles,
} from '@jini-ai/core/agent-handles';
import { useT } from '../../../i18n/index.js';
import { Icon } from '../../../../react/components/Icon.js';
import {
  ACCENT_SWATCHES,
  DEFAULT_ACCENT_COLOR,
  applyAppearanceToDocument,
  normalizeAccentColor,
  resolveAccentColor,
} from '../../../../utils/appearance.js';
import { ACCENT_SWATCH_PRESETS, THEME_OPTIONS } from '../../constants.js';
import type { SettingsThemeChoice } from '../../types.js';

export interface AppearanceTabProps {
  theme: SettingsThemeChoice;
  onThemeChange: (theme: SettingsThemeChoice) => void;
  /** Candidate `#rrggbb` accent color; invalid/missing falls back to
   *  `DEFAULT_ACCENT_COLOR` for display (the raw value is not mutated). */
  accentColor?: string;
  onAccentColorChange: (accentColor: string) => void;
  /** Swatch palette. Defaults to this package's neutral 8-color set. */
  accentSwatches?: readonly string[];
  /** Live-previews the picked theme/accent onto `document.documentElement`
   *  via `applyAppearanceToDocument` as the user picks (before any "Save").
   *  Defaults to `true`, matching the origin's live-preview behavior; a host
   *  that applies appearance elsewhere (e.g. its own persisted-config
   *  effect) can turn this off to avoid a double-write. */
  livePreview?: boolean;
  ariaLabel?: string;
  accentLabel?: string;
  defaultAccentAriaLabel?: string;
  customAccentAriaLabel?: string;
  /** This tab's own agent handle. Theme buttons get one sub-handle per theme option; swatches get
   *  one distinct sub-handle per color via `buildAgentListHandles`. */
  agentHandle?: string;
  useTHook?: typeof useT;
}

/** The system / light / dark segmented control. */
function AppearanceThemeControl({ theme, onThemeChange, ariaLabel, agentHandle, t }: {
  theme: AppearanceTabProps['theme'];
  onThemeChange: AppearanceTabProps['onThemeChange'];
  ariaLabel: string;
  agentHandle: string | undefined;
  t: ReturnType<typeof useT>;
}) {
  return (
    <div
      className="jini-seg-control"
      role="group"
      aria-label={ariaLabel}
      style={{ '--seg-cols': THEME_OPTIONS.length } as CSSProperties}
    >
      {THEME_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className={'jini-seg-btn' + (theme === option.value ? ' active' : '')}
          aria-pressed={theme === option.value}
          onClick={() => onThemeChange(option.value)}
          {...agentHandleProps({}, { base: agentHandle, ...({ action: `theme-${option.value}`, role: 'button', label: t(option.label) }) })}
        >
          {option.icon ? <Icon name={option.icon} size={14} aria-hidden="true" /> : null}
          <span className="jini-seg-title">{t(option.label)}</span>
        </button>
      ))}
    </div>
  );
}

/** Decorative pencil over the custom color input; clicks pass through to the input. */
function CustomAccentIcon() {
  return (
    <svg className="jini-accent-custom-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M11 2.5 13.5 5 6 12.5l-3.2.7.7-3.2z" />
    </svg>
  );
}

/**
 * Theme (system/light/dark) segmented control + accent-color swatch grid
 * with a custom color picker. Origin: `AppearanceSection` in
 * `SettingsDialog.tsx` — GENERIC, no product coupling beyond the (already
 * dropped) analytics tracking calls.
 */
export function AppearanceTab({
  theme,
  onThemeChange,
  accentColor,
  onAccentColorChange,
  accentSwatches = ACCENT_SWATCHES,
  livePreview = true,
  ariaLabel,
  accentLabel,
  defaultAccentAriaLabel,
  customAccentAriaLabel,
  agentHandle,
  useTHook = useT,
}: AppearanceTabProps) {
  const t = useTHook();
  const resolvedAccent = resolveAccentColor({ value: accentColor });
  const swatchHandles = agentHandle ? buildAgentListHandles({ prefix: agentSubHandle({ base: agentHandle, action: 'swatch' }), ids: accentSwatches }) : undefined;
  const resolvedAriaLabel = ariaLabel ?? t('Appearance');
  const resolvedAccentLabel = accentLabel ?? t('Accent color');
  const resolvedCustomAccentAriaLabel = customAccentAriaLabel ?? t('Custom accent color');

  const appliedTheme = theme === 'system' ? undefined : theme;
  useLayoutEffect(() => {
    if (!livePreview) return;
    applyAppearanceToDocument({ ...(appliedTheme ? { theme: appliedTheme } : {}), accentColor: resolvedAccent });
  }, [livePreview, appliedTheme, resolvedAccent]);

  return (
    <section className="jini-settings-section jini-settings-appearance">
      <AppearanceThemeControl
        theme={theme}
        onThemeChange={onThemeChange}
        ariaLabel={resolvedAriaLabel}
        agentHandle={agentHandle}
        t={t}
      />

      <div className="jini-field">
        <span className="jini-field-label">{resolvedAccentLabel}</span>
        <div className="jini-accent-swatches" role="radiogroup" aria-label={resolvedAccentLabel}>
          {accentSwatches.map((color, index) => {
            const active = resolvedAccent === color;
            const nameKey = ACCENT_SWATCH_PRESETS.find((swatch) => swatch.color === color.toLowerCase())?.nameKey ?? color;
            const swatchLabel = color === DEFAULT_ACCENT_COLOR && defaultAccentAriaLabel !== undefined ? defaultAccentAriaLabel : t(nameKey);
            return (
              <button
                key={color}
                type="button"
                className={`jini-accent-swatch${active ? ' active' : ''}`}
                style={{ background: color }}
                aria-label={swatchLabel}
                title={color}
                aria-checked={active}
                role="radio"
                onClick={() => onAccentColorChange(normalizeAccentColor({ value: color }) ?? color)}
                {...agentHandleProps({}, { base: swatchHandles?.[index], ...({ role: 'button', label: swatchLabel }) })}
              />
            );
          })}
          {/* A bare color input looks like one more swatch of the current color. */}
          <span className="jini-accent-custom">
            <input
              type="color"
              title={resolvedCustomAccentAriaLabel}
              aria-label={resolvedCustomAccentAriaLabel}
              className="jini-accent-swatch-picker"
              value={resolvedAccent}
              onChange={(event) => onAccentColorChange(event.target.value)}
              {...agentHandleProps({}, { base: agentHandle, ...({ action: 'custom-accent', role: 'field', label: resolvedCustomAccentAriaLabel }) })}
            />
            <CustomAccentIcon />
          </span>
        </div>
      </div>
    </section>
  );
}
