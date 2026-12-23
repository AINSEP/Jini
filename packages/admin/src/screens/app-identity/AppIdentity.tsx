import type { FormEvent } from 'react';
import { agentHandle } from '@jini-ai/core/agent-handles';
import type { Translate } from '@jini-ai/core/text';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';

import type { AppIdentity as AppIdentityValue } from './rules.js';

/** @file App identity settings screen (name, icon, web address). Markup only. */

export interface AppIdentityController {
  loaded: boolean;
  loadError: string | null;
  reload: () => Promise<void>;
  draft: AppIdentityValue;
  change: (patch: Partial<AppIdentityValue>) => void;
  dirty: boolean;
  problem: string | null;
  saving: boolean;
  saveError: string | null;
  saved: boolean;
  onSave: (event: FormEvent) => Promise<void>;
  onPickIcon?: (() => Promise<void>) | undefined;
  t: Translate;
}

export interface AppIdentityProps {
  /** The host's binding of `useAppIdentity`. */
  useAppIdentityHook: () => AppIdentityController;
  /** `false` when a surrounding shell already shows the screen's title. */
  showPageHeader?: boolean | undefined;
}

function PageHeader({ t }: { t: Translate }) {
  return (
    <div className="jini-page-header">
      <div className="jini-page-header-text">
        <p className="jini-page-kicker">{t('Administration')}</p>
        <h1 className="jini-page-title">{t('App identity')}</h1>
        <p className="jini-page-description">{t('The name, icon and web address people see for this app.')}</p>
      </div>
    </div>
  );
}

function FormStatus({ controller }: { controller: AppIdentityController }) {
  const { saveError, problem, dirty, saved, t } = controller;
  return (
    <>
      {saveError ? <span className="jini-save-error" role="alert">{saveError}</span> : null}
      {dirty && problem ? <span className="jini-save-error" role="alert">{t(problem)}</span> : null}
      {saved && !dirty ? <span className="jini-save-success">{t('Saved.')}</span> : null}
    </>
  );
}

function IconField({ controller }: { controller: AppIdentityController }) {
  const { draft, change, onPickIcon, t } = controller;
  return (
    <>
      <label>
        {t('Icon address')}
        <input value={draft.iconUrl} onChange={(e) => change({ iconUrl: e.target.value })} {...agentHandle({ handle: 'app-identity-icon' }, { role: 'field', label: "The app's icon address" })} />
      </label>
      {draft.iconUrl ? <img className="jini-app-identity-icon" src={draft.iconUrl} alt={t('App icon preview')} width={64} height={64} /> : null}
      {onPickIcon ? (
        <button type="button" onClick={() => void onPickIcon()} {...agentHandle({ handle: 'app-identity-pick-icon' }, { role: 'button', label: 'Choose an icon for the app' })}>
          {t('Choose icon')}
        </button>
      ) : null}
    </>
  );
}

function IdentityForm({ controller }: { controller: AppIdentityController }) {
  const { draft, change, dirty, problem, saving, onSave, t } = controller;
  return (
    <form onSubmit={onSave} noValidate className="jini-notice jini-integrations-form jini-form-measure">
      <FormStatus controller={controller} />
      <label>
        {t('Name')}
        <input value={draft.name} onChange={(e) => change({ name: e.target.value })} required {...agentHandle({ handle: 'app-identity-name' }, { role: 'field', label: "The app's name" })} />
      </label>
      <IconField controller={controller} />
      <label>
        {t('Web address')}
        <input type="url" value={draft.webAddress} onChange={(e) => change({ webAddress: e.target.value })} {...agentHandle({ handle: 'app-identity-web-address' }, { role: 'field', label: "The app's web address" })} />
      </label>
      <button type="submit" disabled={saving || !dirty || problem !== null} {...agentHandle({ handle: 'app-identity-save' }, { role: 'button', label: "Save the app's name, icon and web address" })}>
        {saving ? t('Saving…') : t('Save changes')}
      </button>
    </form>
  );
}

function IdentityBody({ controller }: { controller: AppIdentityController }) {
  const { loaded, loadError, reload, t } = controller;
  if (loadError) {
    return <LoadFailureNotice message={t('Could not load the app identity.')} detail={loadError} onRetry={reload} retryLabel={t('Try again')} retryingLabel={t('Retrying…')} />;
  }
  if (!loaded) return <div className="jini-notice">{t('Loading app identity…')}</div>;
  return <IdentityForm controller={controller} />;
}

export function AppIdentity({ useAppIdentityHook, showPageHeader = true }: AppIdentityProps) {
  const controller = useAppIdentityHook();
  return (
    <div className="jini-page jini-app-identity-page">
      {showPageHeader ? <PageHeader t={controller.t} /> : null}
      <IdentityBody controller={controller} />
    </div>
  );
}
