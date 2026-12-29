import type { DocumentsUi } from './ports.js';
import { useState } from 'react';
import type { WorkbookPickerPorts } from './ports.js';
import { chartType, maxSlideHtml, slideLayout, type ChartSource, type SlideContent, type SlideLayout } from '../../slides.js';
import { AssetPicker } from './AssetPicker.js';
import { SlideCodeField } from './SlideCodeField.js';
import { layoutLabels } from './slide-design.js';

type Update = (slide: SlideContent) => void;
type PickerBridge = WorkbookPickerPorts;
type Column = Extract<SlideContent, { layout: 'two-column' }>['left'];

function ColumnFields({ ui, side, value, change }: {
  side: 'Left' | 'Right'; value: Column; change: (value: Column) => void;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <fieldset className="jini-office-slide-column-fields">
    <legend>{t(side === 'Left' ? 'Left column' : 'Right column')}</legend>
    <label>{t(side === 'Left' ? 'Left heading' : 'Right heading')}<input value={value.heading} maxLength={64} onChange={(event) => change({ ...value, heading: event.currentTarget.value })} /></label>
    <label>{t(side === 'Left' ? 'Left text' : 'Right text')}<textarea value={value.text} maxLength={720} rows={4} onChange={(event) => change({ ...value, text: event.currentTarget.value })} /></label>
  </fieldset>;
}

function ChartFields({ ui, source, change }: { source: ChartSource; change: (value: ChartSource) => void } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <>
    <label>{t('Worksheet')}<input value={source.worksheet} maxLength={31} placeholder={t('First worksheet')} onChange={(event) => change({ ...source, worksheet: event.currentTarget.value })} /></label>
    <label>{t('Cell range')}<input value={source.range} maxLength={20} placeholder={t('A1:B8')} onChange={(event) => change({ ...source, range: event.currentTarget.value })} /></label>
    <p className="jini-office-slide-hint">{t('Use two adjacent columns, labels then values, with up to 24 rows.')}</p>
    <label className="jini-office-slide-check"><input type="checkbox" checked={source.headers} onChange={(event) => change({ ...source, headers: event.currentTarget.checked })} />{t('First row contains headers')}</label>
  </>;
}

const chartTypeLabels = { bar: 'Bar', line: 'Line', pie: 'Pie' } as const;

function AssetDetails({ ui, content, update }: { content: Extract<SlideContent, { layout: 'image' | 'chart' }>; update: Update } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  if (content.layout === 'chart') {
    return content.source && <>
      <label>{t('Chart type')}<select value={content.chartType ?? 'bar'}
        onChange={(event) => update({ ...content, chartType: chartType.parse(event.currentTarget.value) })}>
        {chartType.options.map((type) => <option key={type} value={type}>{t(chartTypeLabels[type])}</option>)}
      </select></label>
      <ChartFields ui={ui} source={content.source} change={(source) => update({ ...content, source })} />
    </>;
  }
  const { image } = content;
  return image && <label>{t('Image description')}<input value={image.alt} maxLength={200}
    onChange={(event) => update({ ...content, image: { ...image, alt: event.currentTarget.value } })} /></label>;
}

function AssetFields({ ui, bridge, content, update }: {
  bridge: PickerBridge; content: Extract<SlideContent, { layout: 'image' | 'chart' }>; update: Update;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const [picker, setPicker] = useState(false);
  const image = content.layout === 'image';
  const source = image ? content.image : content.source;
  const choose = (reference: `LIB:${string}`) => update(image
    ? { ...content, image: { reference, alt: content.image?.alt ?? '' } }
    : { ...content, source: { reference, worksheet: '', range: 'A1:B8', headers: true } });
  const clear = () => update(image ? { ...content, image: null } : { ...content, source: null });
  return <>
    <div className="jini-office-slide-actions">
      <button className="jini-office-button" type="button" onClick={() => setPicker(true)} disabled={!bridge.library || (!image && !bridge.sheets)}>
        {source ? t('Replace') : t('Choose')} {image ? t('image') : t('spreadsheet')}
      </button>
      {source && <button className="jini-office-button" type="button" onClick={clear}>{t('Clear')}</button>}
    </div>
    <AssetDetails ui={ui} content={content} update={update} />
    {source && <p className="jini-office-slide-hint jini-office-slide-reference">{source.reference}</p>}
    {picker && bridge.library && <AssetPicker ui={ui} bridge={{ ...bridge, library: bridge.library }} chart={!image} onSelect={choose} onClose={() => setPicker(false)} />}
  </>;
}

function LayoutFields({ ui, content, bridge, update }: { content: SlideContent; bridge: PickerBridge; update: Update } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  switch (content.layout) {
    case 'title': return <label>{t('Subtitle')}<textarea value={content.subtitle} rows={3} maxLength={280}
      onChange={(event) => update({ ...content, subtitle: event.currentTarget.value })} /></label>;
    case 'bullets': return <label>{t('Bullets')}<textarea value={content.bullets.join('\n')} rows={7} maxLength={1287}
      onChange={(event) => update({ ...content, bullets: event.currentTarget.value ? event.currentTarget.value.split(/\r?\n/u) : [] })} />
      <span className="jini-office-slide-hint">{t('One bullet per line. Up to 8 bullets, 160 characters each.')}</span>
    </label>;
    case 'two-column': return <>
      <ColumnFields ui={ui} side="Left" value={content.left} change={(left) => update({ ...content, left })} />
      <ColumnFields ui={ui} side="Right" value={content.right} change={(right) => update({ ...content, right })} />
    </>;
    case 'image':
    case 'chart': return <AssetFields ui={ui} key={content.layout} bridge={bridge} content={content} update={update} />;
    case 'html': return <>
      <SlideCodeField label={t('Slide HTML')} value={content.html} maxLength={maxSlideHtml} rows={16} collapsed onChange={(html) => update({ ...content, html })} />
      <label>{t('Section')}<input value={content.section} maxLength={120}
        onChange={(event) => update({ ...content, section: event.currentTarget.value })} /></label>
      <label>{t('Source line')}<input value={content.footnote} maxLength={360}
        onChange={(event) => update({ ...content, footnote: event.currentTarget.value })} /></label>
      <label className="jini-office-slide-check"><input type="checkbox" checked={content.chrome}
        onChange={(event) => update({ ...content, chrome: event.currentTarget.checked })} />{t('Show deck header and footer')}</label>
    </>;
  }
}

export function SlideInspector({ ui, content, bridge, update, changeLayout, disabled }: {
  content: SlideContent; bridge: PickerBridge; update: Update; changeLayout: (layout: SlideLayout) => void; disabled: boolean;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <fieldset className="jini-office-slide-inspector" disabled={disabled}>
    <legend>{t('Slide details')}</legend>
    <label>{t('Layout')}<select value={content.layout} onChange={(event) => changeLayout(slideLayout.parse(event.currentTarget.value))}>{slideLayout.options.map((layout) => <option key={layout} value={layout}>{t(layoutLabels[layout])}</option>)}</select></label>
    <label>{t('Slide title')}<input value={content.title} maxLength={120} onChange={(event) => update({ ...content, title: event.currentTarget.value })} /></label>
    <LayoutFields ui={ui} content={content} bridge={bridge} update={update} />
    <label>{t('Speaker notes')}<textarea value={content.notes} maxLength={6000} rows={5} onChange={(event) => update({ ...content, notes: event.currentTarget.value })} /></label>
  </fieldset>;
}
