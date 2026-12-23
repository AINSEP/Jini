import { SecretInput } from '../kit.js';

import { useTotpSettings, useTotpSettingsForm } from './TotpSettings.hooks.js';

import { type Translate } from '@jini-ai/core/text';
import type { TotpSettingsPort } from '@jini-ai/core/contracts/site/user-management-react';
export type { TotpSettingsPort } from '@jini-ai/core/contracts/site/user-management-react';

/** Owner settings hold setup secrets only until confirmation/cancellation or unmount.
 * @complexity O(1): one bounded status read on mount and one request per explicit action; no polling.
 */
export function TotpSettings({ port, translate: t, useTotpSettingsHook = useTotpSettings, useTotpSettingsFormHook = useTotpSettingsForm }: { port: TotpSettingsPort; translate: Translate; useTotpSettingsHook?: typeof useTotpSettings; useTotpSettingsFormHook?: typeof useTotpSettingsForm }) {
  const { status, error } = useTotpSettingsHook({ port, t });
  if (error) return <p role="alert">{error}</p>;
  if (!status?.isOwner || !status.available) return null;
  return <TotpSettingsForm port={port} enrolled={status.enrolled} t={t} useTotpSettingsFormHook={useTotpSettingsFormHook} />;
}

const isTotpRemovalDisabled = ({ busy, password, code }: { busy: boolean; password: string; code: string }) => busy || !password || !code;

function TotpSettingsForm({ port, enrolled: initialEnrolled, t, useTotpSettingsFormHook }: { port: TotpSettingsPort; enrolled: boolean; t: Translate; useTotpSettingsFormHook: typeof useTotpSettingsForm }) {
  const { enrolled, setup, password, setPassword, code, setCode, busy, error, message, passwordId, clear, enroll, confirm, remove } = useTotpSettingsFormHook({ port, initialEnrolled, t });
  return <section className="jini-card">
    <h3>{t('Authenticator app')}</h3>
    <p>{t(enrolled ? 'Your authenticator code is required at every sign-in, including desktop.' : 'Add an authenticator app to require a code when signing in as the owner.')}</p>
    {setup ? <form className="jini-field-group" onSubmit={confirm}>
      <p>{t('Add this setup key to your authenticator app, then enter its six-digit code. Keep the key private.')}</p>
      <code data-agent-private="">{setup.secret}</code>
      <CodeInput code={code} setCode={setCode} t={t} />
      <div className="jini-editor-actions">
        <button className="jini-btn-primary" disabled={busy}>{t('Confirm authenticator')}</button>
        <button type="button" className="jini-btn-secondary" disabled={busy} onClick={clear}>{t('Cancel')}</button>
      </div>
    </form> : <form className="jini-field-group" onSubmit={enroll}>
      <div className="field jini-field">
        <label className="jini-field-label" htmlFor={passwordId}>{t('Current owner password')}</label>
        <SecretInput id={passwordId} className="jini-input" label={t('Current owner password')} autoComplete="current-password" data-agent-private="" value={password} onChange={event => setPassword(event.target.value)} />
      </div>
      <CodeInput code={code} setCode={setCode} t={t} visible={enrolled} />
      <div className="jini-editor-actions">
        <button className="jini-btn-primary" disabled={busy || !password}>{t(enrolled ? 'Replace authenticator' : 'Set up authenticator')}</button>
        {enrolled ? <button type="button" className="jini-btn-danger" disabled={isTotpRemovalDisabled({ busy, password, code })} onClick={remove}>{t('Remove authenticator')}</button> : null}
      </div>
    </form>}
    {error ? <p role="alert">{error}</p> : null}
    {message ? <p role="status">{message}</p> : null}
  </section>;
}

function CodeInput({ code, setCode, t, visible = true }: { code: string; setCode: (code: string) => void; t: Translate; visible?: boolean }) {
  if (!visible) return null;
  return <label className="field jini-field"><span className="jini-field-label">{t('Authenticator code')}</span><input className="jini-input" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} data-agent-private="" value={code} onChange={event => setCode(event.target.value)} /></label>;
}
