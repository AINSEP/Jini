import { reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';
import { runPasskeyCeremony } from './passkey-browser.js';
import { usePasskeySettings, usePasskeySignIn } from './Passkeys.hooks.js';

import { type Translate } from '@jini-ai/core/text';
import type { PasskeySettingsPort, PasskeySignInPort } from '@jini-ai/core/contracts/site/user-management-react';
export type { PasskeySettingsPort, PasskeySignInPort } from '@jini-ai/core/contracts/site/user-management-react';
type Ceremony = typeof runPasskeyCeremony;
// Existing injected hooks may only expose ordinary ceremony errors.
type PasskeyHook<T extends (...args: never[]) => { chunkFailed: boolean }> =
  (...args: Parameters<T>) => Omit<ReturnType<T>, 'chunkFailed'> & { chunkFailed?: boolean };

/** Explicit alternative to a TOTP code; password proof remains required. O(1), two single-send calls. */
export function PasskeySignIn({ port, pendingToken, onComplete, translate: t, ceremony = runPasskeyCeremony, usePasskeySignInHook = usePasskeySignIn }: {
  port: PasskeySignInPort; pendingToken: string; onComplete: () => void | Promise<void>; translate: Translate; ceremony?: Ceremony;
} & { usePasskeySignInHook?: PasskeyHook<typeof usePasskeySignIn> }) {
  const { busy, error, chunkFailed, signIn } = usePasskeySignInHook({ port, pendingToken, onComplete, t, ceremony });
  return <div><button type="button" className="jini-btn-secondary" disabled={busy} onClick={signIn}>{t(busy ? 'Waiting for passkey…' : 'Use a passkey')}</button>
    <PasskeyError error={error} chunkFailed={chunkFailed} t={t} /></div>;
}

/** Settings use the same owner password/TOTP management policy, with public credential ids only.
 * @complexity O(n), n <= 5 credentials; one mount read and explicit single-send actions, no polling.
 */
export function PasskeySettings({ port, translate: t, ceremony = runPasskeyCeremony, usePasskeySettingsHook = usePasskeySettings }: { port: PasskeySettingsPort; translate: Translate; ceremony?: Ceremony } & { usePasskeySettingsHook?: PasskeyHook<typeof usePasskeySettings> }) {
  const { status, error, chunkFailed, busy, password, setPassword, code, setCode, action } = usePasskeySettingsHook({ port, t, ceremony });
  if (!status?.isOwner) return error ? <p role="alert">{error}</p> : null;
  return <section className="jini-card"><h3>{t('Passkeys')}</h3>
    <p>{t('Use a passkey after your password instead of an authenticator code. Keep your authenticator app and recovery codes as a fallback.')}</p>
    <div className="jini-field-group">
      <label className="field jini-field"><span className="jini-field-label">{t('Current owner password')}</span><input className="jini-input" type="password" autoComplete="current-password" data-agent-private="" value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label className="field jini-field"><span className="jini-field-label">{t('Authenticator code')}</span><input className="jini-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} data-agent-private="" value={code} onChange={event => setCode(event.target.value)} /></label>
      <div className="jini-editor-actions">
        <button type="button" className="jini-btn-primary" disabled={busy || !password || !code || status.credentials.length >= 5} onClick={() => action()}>{t('Add passkey')}</button>
      </div>
    </div>
    <ul className="jini-field-group">{status.credentials.map((credential, index) => <li key={credential.id}>{t('Passkey')} {index + 1} <button type="button" className="jini-btn-danger" disabled={busy || !password || !code} onClick={() => action(credential.id)}>{t('Remove passkey')} {index + 1}</button></li>)}</ul>
    <PasskeyError error={error} chunkFailed={chunkFailed} t={t} />
  </section>;
}

function PasskeyError({ error, chunkFailed, t }: { error: string; chunkFailed: boolean | undefined; t: Translate }) {
  // A local ceremony retry cannot fetch a chunk removed by a deployment.
  if (chunkFailed) return <div className="jini-kit-error" role="alert">
    <p className="jini-kit-error-text">{staleChunkTitle(undefined, typeof document === 'undefined' ? undefined : document)}</p>
    <p>{t(STALE_CHUNK_MESSAGE)}</p>
    <button type="button" className="jini-kit-error-retry" onClick={() => reloadCurrentTab(window)}>{t('Reload')}</button>
  </div>;
  return error ? <p role="alert">{error}</p> : null;
}
