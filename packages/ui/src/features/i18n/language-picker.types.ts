import type { ButtonHTMLAttributes, ComponentType, ElementType } from 'react';

export interface LanguagePickerLocale {
  readonly code: string;
  readonly label: string;
  readonly nativeLabel?: string;
  readonly rtl?: boolean;
}

/** Host buttons must forward native button semantics and keyboard/ARIA attributes. */
export interface LanguagePickerKit {
  Button: ElementType<ButtonHTMLAttributes<HTMLButtonElement>>;
  Icon: ComponentType<{ name: 'check'; size: number }>;
}

export interface LanguagePickerProps {
  locales: readonly LanguagePickerLocale[];
  value: string;
  onChange: (locale: string) => void;
  kit: LanguagePickerKit;
  dir?: 'ltr' | 'rtl';
  ariaLabel?: string;
  agentHandle?: string;
  useTHook?: () => (key: string) => string;
}
