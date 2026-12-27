import { SlideModal } from './SlideModal.js';
import { SlidePreview } from './SlidePreview.js';
import type { DeckEditorApi, DeckInternals } from './useDeckEditor.js';
import type { Translate } from './ports.js';

export type DeckViewTool = 'zoom' | 'grid';

type Props = Pick<DeckInternals, 'ui' | 'bridge' | 'view'> & {
  t: Translate;
  editor: DeckEditorApi;
  close(): void;
};

const magnifications = [0, 50, 75, 100, 125, 150, 200];

function ZoomOptions({ t, view, close }: Props) {
  return <div className="jini-office-slide-choices">
    {magnifications.map((percent) => <button key={percent} type="button" className="jini-office-button is-tonal"
      aria-pressed={view.zoom === percent} onClick={() => { view.setZoom(percent); close(); }}>
      {percent ? t('{percent}%', { percent }) : t('Fit')}
    </button>)}
  </div>;
}

function SlideGrid({ ui, t, bridge, editor, close }: Props) {
  const { deck, content, slide, draft, pending, selectSlide } = editor;
  return <ol className="jini-office-slide-grid">
    {deck.slides.map(({ id, content: saved }, index) => {
      const current = id === slide.id;
      return <li key={id}><button type="button" className="jini-office-button is-tonal"
        disabled={!current && (pending || Boolean(draft))} aria-current={current ? 'step' : undefined}
        aria-label={t('Slide {position} · {title}', { position: index + 1, title: saved.title || t('Untitled slide') })}
        onClick={() => { selectSlide(id); close(); }}>
        <SlidePreview ui={ui} bridge={bridge.decks} deck={deck} index={index} theme={deck.theme}
          content={current ? content : saved} previewOnly miniature />
        <span>{index + 1}. {saved.title || t('Untitled slide')}</span>
      </button></li>;
    })}
  </ol>;
}

export function DeckViewDialog({ tool, ...props }: Props & { tool: DeckViewTool }) {
  const { ui, t, close } = props;
  const title = t(tool === 'zoom' ? 'Zoom' : 'Grid view');
  return <SlideModal ui={ui} title={title} onClose={close} className={tool === 'grid' ? 'jini-office-slide-grid-dialog' : ''}>
    <h2>{title}</h2>
    {tool === 'zoom' ? <ZoomOptions {...props} /> : <SlideGrid {...props} />}
  </SlideModal>;
}
