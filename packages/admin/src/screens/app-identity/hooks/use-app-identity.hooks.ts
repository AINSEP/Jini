import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Translate } from '@jini-ai/core/text';

import { appIdentityProblem, describeAppIdentityError, EMPTY_APP_IDENTITY, isAppIdentityDirty, trimAppIdentity, type AppIdentity } from '../rules.js';
import type { AppIdentityController } from '../AppIdentity.js';

/** @file Load, draft and save for the app identity screen. */

/** The host's storage for the app identity. */
export interface AppIdentityPort {
  load(): Promise<AppIdentity>;
  /** Return the stored values when the host normalises them; otherwise the sent ones are kept. */
  save(required: { identity: AppIdentity }): Promise<AppIdentity | void>;
  /** Choose or upload an icon and return its address; `null` when cancelled. Omit for no button. */
  pickIcon?: (() => Promise<string | null>) | undefined;
}

const sameKey = (key: string): string => key;

export function useAppIdentity({ port }: { port: AppIdentityPort }, { t = sameKey }: { t?: Translate | undefined } = {}): AppIdentityController {
  const [stored, setStored] = useState<AppIdentity | null>(null);
  const [draft, setDraft] = useState<AppIdentity>(EMPTY_APP_IDENTITY);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const loadGeneration = useRef(0);
  // The error stays up until a retry settles, so the retry button keeps focus.
  const load = (): Promise<void> => {
    const generation = ++loadGeneration.current;
    return port.load().then(
      (identity) => {
        if (generation !== loadGeneration.current) return;
        setStored(identity);
        setDraft(identity);
        setLoadError(null);
      },
      (error: unknown) => {
        if (generation === loadGeneration.current) setLoadError(describeAppIdentityError({ error, fallbackCode: 'APP_IDENTITY_LOAD_FAILED' }));
      },
    );
  };

  useEffect(() => {
    void load();
    return () => { loadGeneration.current += 1; };
    // Once per mount: a host's inline port object must not reload over the person's edits.
  }, []);

  const change = (patch: Partial<AppIdentity>): void => setDraft((current) => ({ ...current, ...patch }));
  const fail = (error: unknown): void => setSaveError(describeAppIdentityError({ error, fallbackCode: 'APP_IDENTITY_SAVE_FAILED' }));

  async function onSave(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (appIdentityProblem({ identity: draft })) return;
    const sent = draft;
    const identity = trimAppIdentity({ identity: sent });
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const next = (await port.save({ identity })) ?? identity;
      setStored(next);
      // Anything typed while the save ran is newer than the reply.
      setDraft((current) => (current === sent ? next : current));
      setSaved(true);
    } catch (error) {
      fail(error);
    } finally {
      setSaving(false);
    }
  }

  const pickIcon = port.pickIcon;
  const onPickIcon = pickIcon
    ? async (): Promise<void> => {
        setSaveError(null);
        try {
          const iconUrl = await pickIcon.call(port);
          if (iconUrl !== null) change({ iconUrl });
        } catch (error) {
          fail(error);
        }
      }
    : undefined;

  return {
    loaded: stored !== null,
    loadError,
    reload: load,
    draft,
    change,
    dirty: stored !== null && isAppIdentityDirty({ saved: stored, draft }),
    problem: appIdentityProblem({ identity: draft }),
    saving,
    saveError,
    saved,
    onSave,
    onPickIcon,
    t,
  };
}
