import { useEffect, useState } from 'react';
import { loadSettingsChromeDictionary } from '@jini-ai/core/settings/dictionaries';

export function useSettingsChromeDictionary(locale: string) {
  const [loaded, setLoaded] = useState<{ locale: string; dictionary: Readonly<Record<string, string>> | undefined }>();
  useEffect(() => {
    let active = true;
    void loadSettingsChromeDictionary(locale).then(dictionary => {
      // A previous locale can finish loading after the user picks another language.
      if (active) setLoaded({ locale, dictionary });
    }, () => { /* The other translator tiers keep the screen usable. */ });
    return () => { active = false; };
  }, [locale]);
  return loaded?.locale === locale ? loaded.dictionary : undefined;
}
