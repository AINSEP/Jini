import { useEffect, useState } from 'react';
import type { DictionaryTranslator } from '@jini-ai/core/text';
import { skillsCopy } from './load.js';

/** This dialog also mounts in the dock. Its source strings are English. */
export function useConfirmationCopy(locale: string) {
  const [loaded, setLoaded] = useState<{ locale: string; t: DictionaryTranslator }>();
  useEffect(() => {
    if (locale === 'en') return undefined;
    let active = true;
    void skillsCopy(locale).then(t => {
      if (active) setLoaded({ locale, t });
    });
    return () => { active = false; };
  }, [locale]);
  return (key: string) => loaded?.locale === locale ? loaded.t({ locale, key }) : key;
}
