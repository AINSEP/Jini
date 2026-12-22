import type { DocumentsUi } from './ports.js';
import { useEffect, useState } from 'react';
import type { LibraryItem, LibraryPage } from './ports.js';
import type { WorkbookPickerPorts } from './ports.js';
import { libraryReference } from './ports.js';
import { SlideModal } from './SlideModal.js';
import { slideError } from './live-decks.js';

type Kind = 'image' | 'csv' | 'xlsx';
type PickerBridge = WorkbookPickerPorts & { library: NonNullable<WorkbookPickerPorts['library']> };
type Result = { page?: LibraryPage | undefined; error?: string | undefined };

function useAssets({ library, sheets }: PickerBridge, kind: Kind, query: string, offset: number) {
  const [result, setResult] = useState<Result>({});
  useEffect(() => {
    let active = true;
    setResult({});
    const timer = window.setTimeout(() => {
      const read = () => kind === 'image' ? library.request({ type: 'list', filter: { kinds: ['image'], query, limit: 24, offset } })
        : sheets?.request({ type: 'list', format: kind, query, offset }) ?? Promise.reject(new Error('Spreadsheets are unavailable.'));
      void read().then((page) => { if (active) setResult({ page }); })
        .catch((error: unknown) => { if (active) setResult({ error: slideError(error, 'Could not load Library files.') }); });
    }, 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [library, sheets, kind, query, offset]);
  return result;
}

function AssetResults({ ui, page, error, select }: Result & { select: (item: LibraryItem) => void } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  if (error) return <p role="alert">{error}</p>;
  if (!page) return <p role="status">{t('Loading Library…')}</p>;
  if (!page.items.length) return <p>{t('No matching files. Import a file in Library first.')}</p>;
  return <ul className="jini-office-slide-asset-list">{page.items.map((item) =>
    <li key={item.id}><button type="button" className="jini-office-button" onClick={() => select(item)}>{item.name}</button></li>)}</ul>;
}

export function AssetPicker({ ui, useAssetsHook = useAssets, bridge, chart, onSelect, onClose }: {
  bridge: PickerBridge; chart: boolean; onSelect: (reference: `LIB:${string}`) => void; onClose: () => void;
} & { ui: DocumentsUi; useAssetsHook?: typeof useAssets }) {
  const { useT } = ui;
  const t = useT();
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const { page, error } = useAssetsHook(bridge, chart ? format : 'image', query, offset);
  const title = chart ? 'Choose a Library spreadsheet' : 'Choose a Library image';
  const select = (item: LibraryItem) => { onSelect(libraryReference(item) as `LIB:${string}`); onClose(); };
  return <SlideModal ui={ui} title={title} onClose={onClose}>
    <div className="jini-office-slide-dialog-header"><h2>{title}</h2></div>
    <div className="jini-office-slide-dialog-fields">
      <label>{t('Search Library')}<input autoFocus value={query} maxLength={240} onChange={(event) => { setQuery(event.currentTarget.value); setOffset(0); }} /></label>
      {chart && <label>{t('File type')}<select value={format} onChange={(event) => {
        setFormat(event.currentTarget.value === 'csv' ? 'csv' : 'xlsx'); setOffset(0);
      }}><option value="xlsx">{t('Excel (.xlsx)')}</option><option value="csv">{t('CSV (.csv)')}</option></select></label>}
    </div>
    <AssetResults ui={ui} page={page} error={error} select={select} />
    <div className="jini-office-slide-nav" aria-label={t('Library pages')}>
      {offset > 0 && <button type="button" className="jini-office-button" onClick={() => setOffset(offset - 24)}>{t('Previous files')}</button>}
      {page?.more && <button type="button" className="jini-office-button" onClick={() => setOffset(offset + 24)}>{t('More files')}</button>}
    </div>
    <div className="jini-office-slide-actions"><button type="button" className="jini-office-button" onClick={onClose}>{t('Cancel')}</button></div>
  </SlideModal>;
}
