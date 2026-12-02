'use client';

import { agentHandleProps, buildAgentListHandles } from '@jini-ai/core/agent-handles';
import type { KeyboardEvent } from 'react';
import { isRtl } from '@jini-ai/core/text';
import { useI18n, useT } from './context.js';
import { useLanguagePicker } from './language-picker.hooks.js';
import type { LanguagePickerProps } from './language-picker.types.js';

/** Shared picker owns accessibility; each host injects its own visual primitives. */
export function LanguagePicker(
  { locales, value, onChange, kit, dir, ariaLabel, agentHandle, useTHook = useT }: LanguagePickerProps,
  _optionalArgs = {},
) {
  const { locale } = useI18n();
  const t = useTHook();
  const direction = dir ?? (isRtl({ locale }) ? 'rtl' : 'ltr');
  const { tabStopIndex, onKeyDown } = useLanguagePicker({ locales, value, onChange, dir: direction });
  const { Button, Icon } = kit;
  const handles = agentHandle ? buildAgentListHandles({ prefix: agentHandle, ids: locales.map(({ code }) => code) }) : undefined;
  return (
    <section className="jini-settings-section jini-settings-language" dir={direction}>
      <div className="jini-settings-language-grid" role="radiogroup" aria-label={ariaLabel ?? t('Language')}>
        {locales.map(({ code, label, nativeLabel, rtl }, index) => (
          <Button key={code} type="button" role="radio" aria-checked={value === code}
            tabIndex={index === tabStopIndex ? 0 : -1}
            className={`jini-settings-language-tile${value === code ? ' active' : ''}`}
            onClick={() => onChange(code)} onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => onKeyDown({ event, index })}
            {...agentHandleProps({}, { base: handles?.[index], role: 'button', label })}>
            <span className="jini-settings-language-tile-text">
              {/* Isolate each native label so mixed scripts cannot reorder adjacent locale codes. */}
              <span className="jini-settings-language-tile-title" lang={code} dir={(rtl ?? isRtl({ locale: code })) ? 'rtl' : 'ltr'}>{nativeLabel ?? label}</span>
              <span className="jini-settings-language-tile-code" dir="ltr">{code}</span>
            </span>
            {value === code ? <Icon name="check" size={16} /> : null}
          </Button>
        ))}
      </div>
    </section>
  );
}
