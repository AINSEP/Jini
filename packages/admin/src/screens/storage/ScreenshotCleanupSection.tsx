import type { ButtonHTMLAttributes, ElementType } from 'react';
import { InfoTip } from '../../react/kit.js';
import type { ScreenshotCleanupClient } from './api/screenshot-cleanup-api.js';
import type { useScreenshotCleanup, ScreenshotCleanupController } from './hooks/use-screenshot-cleanup.hooks.js';
import { formatBytes, type useWiredStorage } from './hooks/use-storage.hooks.js';
import { storageT, type StorageTranslate } from './storage-i18n.js';

const DAY_MS = 24 * 60 * 60 * 1000;
type KitButton = ElementType<ButtonHTMLAttributes<HTMLButtonElement>>;

export function ScreenshotCleanupSection({ client, reportErrors, now, locale, useScreenshotCleanupHook, Button, screenshotAgeDays, screenshotsAnchor, screenshotHeading, t }: { useScreenshotCleanupHook: typeof useScreenshotCleanup; client: ScreenshotCleanupClient; reportErrors: (required: { error: unknown }) => string; now: () => number; locale: string; Button: KitButton; screenshotAgeDays: number; screenshotsAnchor: string; screenshotHeading: string; t: Parameters<typeof useWiredStorage>[0]['t'] }, _optional = {}) {
  const screenshots = useScreenshotCleanupHook({ client, describeError: reportErrors }, {});
  const say: StorageTranslate = key => storageT({ locale, key });
  const heading = t({ locale, key: screenshotHeading });
  return <section id={screenshotsAnchor} className="jini-card" aria-label={heading}>
    <div className="jini-card-head">
      <h2 className="jini-card-title" aria-label={heading}>{heading} <InfoTip label={say('Preview screenshots before deleting them. Newer screenshots are kept.')} triggerLabel={heading} /></h2>
      <div className="jini-page-actions">
        <ScreenshotAction screenshots={screenshots} Button={Button} preview={() => { void screenshots.preview({ before: now() - screenshotAgeDays * DAY_MS }); }} say={key => t({ locale, key })} />
      </div>
    </div>
    <ScreenshotFeedback screenshots={screenshots} locale={locale} t={t} say={say} />
  </section>;
}

function ScreenshotAction({ screenshots, Button, preview, say }: { screenshots: ScreenshotCleanupController; Button: KitButton; preview: () => void; say: StorageTranslate }) {
  const { status } = screenshots.state;
  if (status === 'idle' || status === 'error' || status === 'done') return <Button className="jini-btn-secondary" type="button" onClick={preview}>{say('Show what would be deleted')}</Button>;
  if (status === 'shown') return <Button className="jini-btn-danger" type="button" onClick={() => { void screenshots.confirm(); }}>{say('Delete these screenshots')}</Button>;
  return null;
}

function ScreenshotFeedback({ screenshots: { state }, locale, t, say }: { screenshots: ScreenshotCleanupController; locale: string; t: Parameters<typeof useWiredStorage>[0]['t']; say: StorageTranslate }) {
  if (state.status === 'previewing') return <p className="jini-notice" role="status">{say('Checking…')}</p>;
  if (state.status === 'deleting') return <p className="jini-notice" role="status">{say('Deleting…')}</p>;
  if (state.status === 'error') return <p className="jini-notice jini-notice-error" role="alert">{state.message}</p>;
  if (state.status === 'done') return <p className="jini-notice" role="status">{t({ locale, key: 'Deleted' })}: {state.result.deleted.length} · {t({ locale, key: 'Kept' })}: {state.result.kept.length}</p>;
  if (state.status !== 'shown') return null;
  return <>
    <p className="jini-field-hint"><bdi>{state.preview.count} · {formatBytes({ bytes: state.preview.bytes, locale, t })}</bdi></p>
    {state.preview.items.length === 0 ? <p className="jini-field-hint">{say('No files in this category.')}</p> : <ul className="jini-settings-row-list">
      {state.preview.items.map(item => <li className="jini-settings-row" key={item}><span>{(item.match(/.{1,24}/gsu) ?? ['']).map((part, index) => <span key={index}>{part}<wbr /></span>)}</span></li>)}
    </ul>}
  </>;
}
