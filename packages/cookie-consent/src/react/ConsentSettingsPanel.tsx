import type { ConsentSettingsView } from '@jini-ai/core/contracts/site/cookie-consent-react';
import { useId } from 'react';
import { ConsentBannerFields, ConsentLookFields, ConsentRulesFields, type ConsentFieldsProps, type ConsentLightColors } from './ConsentFields.js';
import { createConsentTranslator } from './settings-panel.hooks.js';

export interface ConsentSettingsPanelProps extends Pick<ConsentFieldsProps, 'problems' | 'limits'> {
  lightColors: ConsentLightColors;
  value: ConsentSettingsView;
  onChange(required: { patch: Partial<ConsentSettingsView> }, optional?: Record<string, never>): void;
  loading: boolean;
  error: string | null;
  status: string;
  /** Host translations keyed by the exact fallback copy; unspecified entries use English. */
  dictionary?: Readonly<Record<string, string>>;
}

/** The composed default for hosts that want one screen: Rules, Banner and Look stacked.
 * Shared jini settings classes keep the panel in the host's design language.
 * Native labels/selects/checkboxes support keyboard use at desktop and narrow widths. */
export function ConsentSettingsPanel({ value, onChange, loading, error, status, dictionary = {}, problems, limits, lightColors }: ConsentSettingsPanelProps) {
  const id = useId();
  const t = createConsentTranslator({ dictionary });
  const fields = { value, onChange, disabled: loading, problems, dictionary, limits };
  return <section className="jini-settings-section" aria-labelledby={`${id}-heading`}>
    <div className="jini-section-head"><div><h4 id={`${id}-heading`}>{t('Site cookie consent')}</h4>
      <p className="jini-hint">{t('Provides the consent mechanism, not legal advice. Review your texts, categories, and privacy policy for your site.')}</p></div></div>
    <p className="jini-hint">{t('Off by default. In opt-in regions, optional scripts stay paused until a visitor chooses. Unclassified third-party scripts use the marketing category. Global Privacy Control disables analytics and marketing.')}</p>
    <ConsentRulesFields {...fields} />
    <ConsentBannerFields {...fields} />
    <ConsentLookFields {...fields} lightColors={lightColors} />
    {error && <p className="jini-hint jini-hint-error" role="alert">{error}</p>}
    <p className="jini-hint" role="status">{status}</p>
  </section>;
}
