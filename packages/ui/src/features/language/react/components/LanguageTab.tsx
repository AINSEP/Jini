import { useT } from '../../../i18n/context.js';
import { LanguagePicker } from '../../../i18n/LanguagePicker.js';
import { Icon } from '../../../../react/components/Icon.js';
import type { LocaleOption } from '../../types.js';

export interface LanguageTabProps {
  locales: readonly LocaleOption[];
  selectedLocale: string;
  onSelectLocale: (code: string) => void;
  ariaLabel?: string;
  agentHandle?: string;
  useTHook?: typeof useT;
}

const kit = { Button: 'button' as const, Icon };

/** Preserve existing hosts' tab API while keeping grid and keyboard behavior in one picker. */
export function LanguageTab(
  { selectedLocale, onSelectLocale, ...props }: LanguageTabProps,
  _optionalArgs = {},
) {
  return <LanguagePicker {...props} value={selectedLocale} onChange={onSelectLocale} kit={kit} />;
}
