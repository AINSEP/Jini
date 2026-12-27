import { useEffect, useState } from 'react';
import type { Locale, LocaleDictionaryLoaders } from './types.js';

const requests = new WeakMap<() => Promise<unknown>, Promise<unknown>>();

function loadOnce<D>(load: () => Promise<D>): Promise<D> {
  const pending = requests.get(load) as Promise<D> | undefined;
  // Concurrent providers and a fallback equal to the active locale can share a request.
  if (pending) return pending;
  const result = Promise.resolve().then(load).catch(error => {
    requests.delete(load);
    throw error;
  });
  requests.set(load, result);
  return result;
}

export function useLoadedDictionary<D>({ locale, dictionaries, loaders }: {
  locale: Locale;
  dictionaries: Partial<Record<Locale, D>> | undefined;
  loaders: LocaleDictionaryLoaders<D> | undefined;
}): D | undefined {
  const ready = dictionaries && Object.hasOwn(dictionaries, locale) ? dictionaries[locale] : undefined;
  const load = loaders && Object.hasOwn(loaders, locale) ? loaders[locale] : undefined;
  const [loaded, setLoaded] = useState<{ load: () => Promise<D>; dictionary: D }>();
  useEffect(() => {
    // An eager entry already supplies this locale.
    if (ready !== undefined || !load) return undefined;
    let current = true;
    void loadOnce(load).then(dictionary => {
      // A slower request must never replace a newer locale.
      if (current) setLoaded({ load, dictionary });
    }, () => { /* The fallback keeps the UI usable if a chunk is unavailable. */ });
    return () => { current = false; };
  }, [load, ready]);
  return ready ?? (loaded?.load === load ? loaded?.dictionary : undefined);
}
