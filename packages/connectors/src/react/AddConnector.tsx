/** @file The "Add connector" dialog: one search box, then paste a URL (or a JSON definition). */

import { useId, useState, type FormEvent } from 'react';
import { marketplaceListings } from '../catalog/marketplace.js';
import { CatalogResults, ConnectorGrid } from './ConnectorGrid.js';
import { ConnectorFailure, ConnectorFilesForm } from './ConnectorFilesForm.js';
import { defaultConnectorLabels } from './copy.js';
import { failedOn, InstallerAlert } from './InstallerAlert.js';
import { FolderFailures, Marketplace, useFolderRows } from './Marketplace.js';
import type { ConnectorsTabContext } from './tabs.js';

/** Searches the host's catalog port, adding curated and folder listings when there are any. */
function CatalogSearch({ context, useFolderRowsHook = useFolderRows }: {
  context: ConnectorsTabContext;
  useFolderRowsHook?: typeof useFolderRows;
}) {
  const { catalog, copy, curated, marketplace, errorText } = context;
  const rows = useFolderRowsHook(marketplace?.folder);
  const extra = curated.length > 0 || rows.length > 0;
  const listings = extra
    ? marketplaceListings({ curated, folder: rows, registry: catalog.listings, search: catalog.query })
    : catalog.listings;
  return (
    <>
      <div className="jini-connectors-page__controls">
        <input
          type="search"
          className="jini-connectors-page__search"
          value={catalog.query}
          onChange={(event) => catalog.setQuery(event.target.value)}
          placeholder={copy.searchPlaceholder}
          aria-label={copy.searchPlaceholder}
        />
        <label className="jini-connectors-page__community">
          <input
            type="checkbox"
            checked={catalog.includeCommunity}
            onChange={(event) => catalog.setIncludeCommunity(event.target.checked)}
          />
          {copy.showCommunityLabel}
        </label>
      </div>
      <FolderFailures rows={rows} errorText={errorText} />
      <CatalogResults context={context} listings={listings} showSource={extra} />
    </>
  );
}

/** A host-supplied registry client (with its own paging) replaces the catalog as the search source. */
function ConnectorSearch({ context }: { context: ConnectorsTabContext }) {
  const { marketplace, copy, curated, errorText } = context;
  if (marketplace?.registry === undefined && marketplace?.fetchEndpoint === undefined) return <CatalogSearch context={context} />;
  return (
    <Marketplace {...marketplace} copy={copy} curated={curated} errorText={errorText} renderListings={(listings) => (
      <ConnectorGrid context={context} listings={listings} showSource />
    )} />
  );
}

function DisabledUrlStatus({ context, serverId }: { context: ConnectorsTabContext; serverId: string }) {
  const { installer, copy, components: { Switch } } = context;
  const enable = installer.setEnabled;
  return (
    <div className="jini-connectors-page__url-status">
      <p role="status">{copy.disabledStatus ?? defaultConnectorLabels.disabledStatus}</p>
      {enable === undefined
        ? <a href={copy.settingsLink}>{copy.settingsLabel}</a>
        : <Switch label={copy.enabledLabel} attrs={{ 'aria-label': copy.enabledLabel }} checked={false} disabled={installer.pendingIds?.has(serverId) ?? false}
            onCheckedChange={({ checked }) => { void enable(serverId, checked).catch(() => undefined); }} />}
    </div>
  );
}

function UrlConnectStatus({ context, target }: { context: ConnectorsTabContext; target: string | undefined }) {
  const { installer, copy } = context;
  const pending = installer.urlConnect;
  if (pending === undefined || pending.targetId !== target) return null;
  if (pending.result.status === 'disabled') return <DisabledUrlStatus context={context} serverId={pending.result.serverId} />;
  if (pending.result.status === 'connected') return <p role="status">{copy.connectedStatus}</p>;
  // Only a sign-in result can carry a link.
  const authUrl = pending.result.status === 'needs_auth' ? pending.result.authUrl : undefined;
  const busy = installer.pendingIds?.has(pending.targetId) ?? false;
  const resume = () => { void installer.connect({ url: pending.targetId }).catch(() => undefined); };
  return (
    <div className="jini-connectors-page__url-status">
      {authUrl === undefined ? null : (
        <a className="jini-connectors-card__action" href={authUrl} target="_blank" rel="noreferrer noopener">{copy.needsAuthStatus}</a>
      )}
      <button type="button" className="jini-connectors-card__action" disabled={busy} onClick={resume}>
        {authUrl === undefined ? copy.needsAuthStatus : copy.checkSignInAction}
      </button>
    </div>
  );
}

function ConnectorsUrlForm({ context }: { context: ConnectorsTabContext }) {
  const { installer, copy } = context;
  const [url, setUrl] = useState('');
  const [submitted, setSubmitted] = useState(installer.urlConnect?.targetId);
  const urlInputId = useId();
  const busy = installer.pendingIds?.has(url.trim()) ?? false;
  const resultId = installer.urlConnect?.targetId === submitted ? installer.urlConnect?.result.serverId : undefined;
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = url.trim();
    // The field keeps the address until the connect settles, so Enter or a second click would send it again.
    if (trimmed === '' || busy) return;
    setSubmitted(trimmed);
    void installer.connect({ url: trimmed }).then(
      () => setUrl((current) => current === url ? '' : current),
      () => undefined,
    );
  };
  return (
    <>
      <form className="jini-connectors-page__url" onSubmit={submit}>
        <label htmlFor={urlInputId}>{copy.pasteUrlLabel}</label>
        <input
          id={urlInputId}
          className="jini-connectors-page__url-input"
          value={url}
          onChange={(event) => {
            const next = event.target.value;
            setUrl(next);
            if (next.trim() !== submitted) setSubmitted(undefined);
          }}
          placeholder={copy.urlPlaceholder}
        />
        <button type="submit" className="jini-connectors-page__url-submit" disabled={busy}>
          {busy ? copy.connectingAction : copy.connectAction}
        </button>
      </form>
      {submitted !== undefined && failedOn(installer, submitted, resultId)
        ? <InstallerAlert installer={installer} copy={copy} errorText={context.errorText} />
        : null}
      <UrlConnectStatus context={context} target={submitted} />
    </>
  );
}

export function AddConnector({ context, open, onOpenChange }: {
  context: ConnectorsTabContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { copy, installer, saveConnectorFiles, errorText, components: { Dialog } } = context;
  const [saving, setSaving] = useState(false);
  return (
    <>
      <button type="button" className="jini-connectors-add" onClick={() => onOpenChange(true)}>{copy.addConnectorAction}</button>
      {open ? (
        <Dialog
          open
          title={copy.addConnectorAction}
          closeLabel={copy.closeAction}
          className="jini-connectors-dialog"
          // Keep the result visible while a file write is outstanding.
          pending={saving}
          onClose={() => onOpenChange(false)}
        >
          {/* A failed action is shown beside what was clicked; only a failed list read belongs up here. */}
          {installer.failureTargetId === undefined ? <InstallerAlert installer={installer} copy={copy} errorText={errorText} /> : null}
          {context.curatedProblems?.map((problem) => (
            <ConnectorFailure key={problem.message} error={problem} errorText={errorText} />
          ))}
          <ConnectorSearch context={context} />
          {saveConnectorFiles === undefined
            ? <ConnectorsUrlForm context={context} />
            : (
              <ConnectorFilesForm save={saveConnectorFiles} copy={copy} errorText={errorText}
                onSavingChange={setSaving} onDone={() => onOpenChange(false)} />
            )}
        </Dialog>
      ) : null}
    </>
  );
}
