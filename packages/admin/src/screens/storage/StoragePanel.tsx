import type { ButtonHTMLAttributes, ElementType } from 'react';
import { InfoTip } from '../../react/kit.js';
import { STORAGE_KINDS, type StorageSummary, type StorageKind } from './storage-summary.js';
import { englishStorageT, type StorageTranslate } from './storage-i18n.js';

export interface StoragePanelProps {
  useStorage: () => {
    phase: 'load' | 'ready' | 'dry-run' | 'outcomes' | 'confirm' | 'live' | 'done';
    classes: Record<StorageKind, readonly { id: string; label: string; bytes: string }[]>;
    outcomes: readonly { id: string; label: string; outcome: string }[];
    summary?: StorageSummary | undefined;
    canConfirm: boolean; lastAutomaticPass?: string; freed?: string; failures?: string; notice?: string;
    dryRun: () => void; confirm: () => void; cleanup: () => void;
  };
  kit: { Button: ElementType<ButtonHTMLAttributes<HTMLButtonElement>> };
  copy: { automatic: string; yours: string; shown: string; dryRun: string; confirm: string; clean: string; lastAutomaticPass: string; freed: string; failures: string };
  links: readonly { label: string; href: string }[];
  translate?: StorageTranslate;
}
type StorageView = ReturnType<StoragePanelProps['useStorage']>;
const EXPLANATIONS = {
  yours: 'Files you manage. Remove them from their own screens.',
  automatic: 'Temporary and rebuildable files cleaned by the automatic policy.',
  shown: 'Measured here; managed by the feature that created them.',
} as const;

export function StoragePanel({ useStorage, kit: { Button }, copy, links, translate: t = englishStorageT }: StoragePanelProps, _optional = {}) {
  const storage = useStorage();
  return <section className="jini-page">
    <StorageOverview storage={storage} copy={copy} t={t} />
    <div className="jini-import-export-grid">{STORAGE_KINDS.map(kind => <section key={kind} className="jini-card" aria-label={copy[kind]}>
      <div className="jini-card-head">
        <h2 className="jini-card-title" aria-label={copy[kind]}>{copy[kind]} <InfoTip label={t(EXPLANATIONS[kind])} triggerLabel={copy[kind]} /></h2>
      </div>
      <StorageItems items={storage.classes[kind]} phase={storage.phase} measured={storage.summary !== undefined} t={t} />
    </section>)}</div>
    <section className="jini-card" aria-label={t('Automatic cleanup')}>
      <div className="jini-card-head">
        <h2 className="jini-card-title" aria-label={t('Automatic cleanup')}>{t('Automatic cleanup')} <InfoTip label={t('Preview automatic cleanup before confirming any deletion.')} triggerLabel={t('Automatic cleanup')} /></h2>
        <div className="jini-toolbar">
          {storage.lastAutomaticPass === undefined ? null : <p className="jini-field-hint">{copy.lastAutomaticPass}: {storage.lastAutomaticPass}</p>}
          <StorageAction Button={Button} storage={storage} copy={copy} />
        </div>
      </div>
      <StorageFeedback storage={storage} copy={copy} t={t} />
    </section>
    {links.length === 0 ? null : <nav className="jini-page-actions" aria-label={t('Related screens')}>
      {links.map(link => <a className="jini-btn-secondary" key={link.href} href={link.href}>{link.label}</a>)}
    </nav>}
  </section>;
}

function StorageOverview({ storage, copy, t }: { storage: StorageView; copy: StoragePanelProps['copy']; t: StorageTranslate }) {
  return <section className="jini-card" aria-label={t('Storage breakdown')} aria-busy={storage.phase === 'load'}>
    <div className="jini-card-head">
      <h2 className="jini-card-title">{t('Total used')}</h2>
      <strong className="jini-card-title"><bdi className="jini-library-num">{storage.summary?.total ?? t('Size unknown')}</bdi></strong>
    </div>
    {storage.phase === 'load' ? <p className="jini-notice" role="status">{t('Loading…')}</p> : null}
    <ul className="jini-settings-row-list">
      {STORAGE_KINDS.map(kind => <li key={kind} className="jini-settings-row">
        <span className="jini-settings-row-key jini-page-header-text">{copy[kind]}</span><bdi className="jini-library-num">{storage.summary?.groups[kind] ?? t('Size unknown')}</bdi>
      </li>)}
    </ul>
  </section>;
}

function StorageItems({ items, phase, measured, t }: { measured: boolean; items: StorageView['classes'][StorageKind]; phase: StorageView['phase']; t: StorageTranslate }) {
  if (items.length === 0) return phase === 'load' || !measured ? null : <p className="jini-field-hint">{t('No files in this category.')}</p>;
  return <ul className="jini-settings-row-list">
    {items.map(item => <li key={item.id} className="jini-settings-row">
      <span className="jini-settings-row-key jini-page-header-text">{item.label}</span><bdi className="jini-library-num">{item.bytes}</bdi>
    </li>)}
  </ul>;
}

function StorageFeedback({ storage, copy, t }: { storage: StorageView; copy: StoragePanelProps['copy']; t: StorageTranslate }) {
  return <>
    {storage.phase === 'dry-run' ? <p className="jini-notice" role="status">{t('Checking…')}</p> : null}
    {storage.phase === 'live' ? <p className="jini-notice" role="status">{t('Cleaning up…')}</p> : null}
    {storage.notice === undefined ? null : <p className="jini-notice" role="status">{storage.notice}</p>}
    {storage.outcomes.length === 0 ? null : <ul className="jini-settings-row-list">
      {storage.outcomes.map(item => <li className="jini-settings-row" key={item.id}>{item.label}: {item.outcome}</li>)}
    </ul>}
    {storage.freed === undefined ? null : <p className="jini-notice" role="status">{copy.freed}: {storage.freed}</p>}
    {storage.failures === undefined ? null : <p className="jini-notice jini-notice-error" role="alert">{copy.failures}: {storage.failures}</p>}
  </>;
}

/** The phase-gated action remains a preview, owner confirmation, then a live pass. */
function StorageAction({ Button, storage, copy }: {
  Button: ElementType<ButtonHTMLAttributes<HTMLButtonElement>>;
  storage: Pick<StorageView, 'phase' | 'canConfirm' | 'dryRun' | 'confirm' | 'cleanup'>;
  copy: { dryRun: string; confirm: string; clean: string };
}) {
  if (storage.phase === 'ready') return <Button type="button" className="jini-btn-secondary" onClick={storage.dryRun}>{copy.dryRun}</Button>;
  if (storage.phase === 'outcomes' && storage.canConfirm) return <Button type="button" className="jini-btn-secondary" onClick={storage.confirm}>{copy.confirm}</Button>;
  if (storage.phase === 'confirm' && storage.canConfirm) return <Button type="button" className="jini-btn-danger" onClick={storage.cleanup}>{copy.clean}</Button>;
  return null;
}
