import type { KeyboardEvent } from 'react';
import type { LanguagePickerProps } from './language-picker.types.js';

/** Horizontal arrows follow visual direction; vertical arrows follow reading order. */
export function nextLanguageIndex(
  { key, index, count, dir }: { key: string; index: number; count: number; dir: 'ltr' | 'rtl' },
  _optionalArgs = {},
): number | undefined {
  if (count === 0) return undefined;
  switch (key) {
    case 'Home': return 0;
    case 'End': return count - 1;
    case 'ArrowDown': return (index + 1) % count;
    case 'ArrowUp': return (index + count - 1) % count;
    case 'ArrowRight': return (index + (dir === 'rtl' ? count - 1 : 1)) % count;
    case 'ArrowLeft': return (index + (dir === 'rtl' ? 1 : count - 1)) % count;
    default: return undefined;
  }
}

/** Focus and selection travel together, matching the ARIA radio-group keyboard pattern. */
export function useLanguagePicker(
  { locales, value, onChange, dir }: Pick<LanguagePickerProps, 'locales' | 'value' | 'onChange'> & { dir: 'ltr' | 'rtl' },
  _optionalArgs = {},
) {
  const selectedIndex = locales.findIndex(({ code }) => code === value);
  const tabStopIndex = Math.max(0, selectedIndex);
  const onKeyDown = ({ event, index }: { event: KeyboardEvent<HTMLButtonElement>; index: number }, _optional = {}) => {
    const next = nextLanguageIndex({ key: event.key, index, count: locales.length, dir });
    if (next === undefined) return;
    event.preventDefault();
    const buttons = event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons?.[next]?.focus();
    onChange(locales[next]!.code);
  };
  return { tabStopIndex, onKeyDown };
}
