import { providerKeyResult } from '@jini-ai/core/errors/catalog';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiKeyMetadata, type ApiKeysPort, type SavedApiKey, type ApiKeyAdd, type ApiKeyReplace,
  type ApiKeyTarget, type ApiKeySwitch,
} from '@jini-ai/core/provider-keys';

/** Supply a stable port per app and owner. Only metadata belongs in React state. */
export function useApiKeys({ port }: { port: ApiKeysPort }) {
  const [data, setData] = useState<{ port: ApiKeysPort; keys: SavedApiKey[] }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<keyof ApiKeysPort | null>(null);
  const generation = useRef(0);
  const sequence = useRef(0);
  const pending = useRef(0);

  const run = useCallback(async <T>(action: keyof ApiKeysPort, operation: () => Promise<T>) => {
    const current = generation.current;
    pending.current++;
    setLoading(true);
    setError(null);
    try {
      const outcome = await providerKeyResult(async () => {
        const result = await operation();
        if (current !== generation.current) return undefined;
        if (action !== 'check') {
          sequence.current += 1;
          const read = sequence.current;
          const keys = (await port.list()).map(apiKeyMetadata);
          if (current === generation.current && read === sequence.current) setData({ port, keys });
        }
        return result;
      });
      if (outcome.ok) return outcome.value;
      if (current === generation.current) setError(action);
      return undefined;
    } finally {
      if (current === generation.current) {
        pending.current -= 1;
        if (!pending.current) setLoading(false);
      }
    }
  }, [port]);

  const refresh = useCallback(() => run('list', async () => true), [run]);
  useEffect(() => {
    void refresh();
    return () => { generation.current++; pending.current = 0; };
  }, [refresh]);

  return {
    keys: data?.port === port ? data.keys : [], loading, error, refresh,
    add: (input: ApiKeyAdd) => run('add', async () => { await port.add(input); return true; }),
    replace: (input: ApiKeyReplace) => run('replace', async () => { await port.replace(input); return true; }),
    switchUse: (input: ApiKeySwitch) => run('switchUse', async () => { await port.switchUse(input); return true; }),
    share: (target: ApiKeyTarget) => run('share', async () => {
      if (!port.share) throw new Error('Unavailable');
      await port.share(target);
      return true;
    }),
    check: (target: ApiKeyTarget) => run('check', () => port.check(target)),
    remove: (target: ApiKeyTarget) => run('remove', () => port.remove(target)),
  };
}
