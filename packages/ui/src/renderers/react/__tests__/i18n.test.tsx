import { describe, expect, it } from 'vitest';
import { render, renderHook, screen } from '@testing-library/react';
import { useT as useSettingsT } from '../../../features/i18n/context.js';
import type { TranslationVars } from '../../../features/i18n/types.js';
import { useT } from '../i18n.js';

function Greeting() {
  const t = useT();
  return <p>{t('Hello, {name}!', { name: 'Ada' })}</p>;
}

describe('default useT', () => {
  it('passes the key straight through with no provider mounted', () => {
    render(<Greeting />);
    expect(screen.getByText('Hello, Ada!')).toBeInTheDocument();
  });

  it('leaves a placeholder literally in place when the vars map does not supply that name', () => {
    function Incomplete() {
      const t = useT();
      return <p>{t('Hi {name}, you have {count} new messages', { name: 'Ada' })}</p>;
    }
    render(<Incomplete />);
    expect(screen.getByText('Hi Ada, you have {count} new messages')).toBeInTheDocument();
  });

  it.each([useT, useSettingsT])('preserves interpolation and identity across rerenders', (useTranslate) => {
    const { result, rerender } = renderHook(useTranslate);
    const translate = result.current;
    const vars = Object.assign(Object.create({ inherited: 'Ada' }), {
      zero: 0, nil: null, unset: undefined,
    }) as TranslationVars;

    expect(translate('{zero}')).toBe('{zero}');
    expect(translate('{zero} {nil} {unset} {missing} {inherited} {zero}', vars))
      .toBe('0 {nil} {unset} {missing} Ada 0');
    rerender();
    expect(result.current).toBe(translate);
  });
});
