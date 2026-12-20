import type { DocumentsUi } from './ports.js';
import type { AnnotationCanvasPort, AnnotationSubmitDetail } from './ports.js';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { defaultDeckStyle, deckStyle, maxChromeHtml, slideSize, type DeckEditRequest, type DecksBridge, type DeckStyle, type SlideDeck } from '../../slides.js';
import { HtmlSlideFrame } from './HtmlSlide.js';
import { SlideModal } from './SlideModal.js';
import { slideError } from './live-decks.js';
import { ColorFields, DialogActions, ShapeFields, useSave } from './style-fields.js';

type Write = (request: DeckEditRequest) => Promise<SlideDeck>;

/** Edits the deck style guide and the header/footer HTML; saving restyles every HTML slide. */
function DeckStyleDialog({ ui, useSaveHook = useSave, deck, write, onClose }: {
  deck: SlideDeck; write: Write; onClose: () => void; ui: DocumentsUi; useSaveHook?: typeof useSave;
}) {
  const { useT } = ui;
  const t = useT();
  const [draft, setDraft] = useState<DeckStyle>(deck.style ?? defaultDeckStyle);
  const [revision] = useState(deck.revision);
  const save = useSaveHook(onClose);
  const update = (patch: Partial<DeckStyle>) => setDraft((previous) => ({ ...previous, ...patch }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = deckStyle.safeParse(draft);
    if (!parsed.success) { save.setError('Check the style guide values.'); return; }
    void save.run(() => write({ type: 'set_style', id: deck.id, revision, style: parsed.data }), 'Could not save the style guide.');
  };
  return <SlideModal ui={ui} title={t('Deck style guide')} onClose={onClose} className="jini-office-slide-tool-dialog is-wide">
    <form onSubmit={submit}>
      <h2>{t('Deck style guide')}</h2>
      <ColorFields t={t} value={draft.colors} onChange={(colors) => update({ colors })} />
      <ShapeFields t={t} draft={draft} update={update} />
      <label>{t('Voice and tone')}<textarea rows={2} maxLength={600} value={draft.tone} onChange={(event) => update({ tone: event.currentTarget.value })} /></label>
      <label>{t('Header HTML')}<textarea className="jini-office-slide-code" rows={4} maxLength={maxChromeHtml} spellCheck={false} value={draft.header}
        onChange={(event) => update({ header: event.currentTarget.value })} /></label>
      <label>{t('Footer HTML')}<textarea className="jini-office-slide-code" rows={4} maxLength={maxChromeHtml} spellCheck={false} value={draft.footer}
        onChange={(event) => update({ footer: event.currentTarget.value })} /></label>
      <p className="jini-office-slide-hint">{t('Header and footer placeholders include page, total, deck, title, section and source. Set data-section on a navigation item to highlight the active section.')}</p>
      {save.error && <p role="alert">{t(save.error)}</p>}
      <DialogActions t={t} busy={save.busy} label={save.busy ? t('Restyling slides…') : t('Save and restyle')} onClose={onClose} />
    </form>
  </SlideModal>;
}

const readDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error('Could not read the marked-up image.'));
  reader.readAsDataURL(file);
});

function useMarkupPort(ui: DocumentsUi, { deck, slideId, stage, onDone }: {
  deck: SlideDeck; slideId: string; stage: { current: HTMLDivElement | null }; onDone: () => void;
}) {
  const { useT, invoke, composeForAssistant } = ui;
  const t = useT();
  return useMemo<AnnotationCanvasPort>(() => ({
    captureSnapshot: async () => {
      const { dataUrl, width, height } = await invoke('deck.capture', { id: deck.id, revision: deck.revision, slideId });
      return { dataUrl, w: width, h: height };
    },
    captureFrameRect: () => stage.current?.getBoundingClientRect() ?? null,
    onSubmit: async (detail: AnnotationSubmitDetail) => {
      try {
        if (!detail.file) return { ok: false, message: t('Draw on the slide first.') };
        await invoke('deck.save_markup', { id: deck.id, revision: deck.revision, slideId, dataUrl: await readDataUrl(detail.file), note: detail.note });
        const position = deck.slides.findIndex(({ id }) => id === slideId) + 1;
        composeForAssistant(t('Revise slide {position} of the "{deck}" deck using my markup. Read the latest revision with deck.get, then use deck.capture (id {deckId}, slideId {slideId}, markup true) and deck.update_slide.', {
          position, deck: deck.title, deckId: deck.id, slideId }));
        onDone();
        return { ok: true };
      } catch (problem) { return { ok: false, message: t(slideError(problem, 'Could not save the markup.')) }; }
    },
  }), [deck, onDone, slideId, stage, t]);
}

/** The owner marks up one slide; the image and note go to the assistant for a revision. */
function SlideMarkupDialog({ ui, useMarkupPortHook = useMarkupPort, bridge, deck, slideId, onClose }: { bridge: DecksBridge; deck: SlideDeck; slideId: string; onClose: () => void } & { ui: DocumentsUi; useMarkupPortHook?: typeof useMarkupPort }) {
  const { useT, AnnotationCanvas } = ui;
  const t = useT();
  const stage = useRef<HTMLDivElement>(null);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [snapshot] = useState(deck);
  const port = useMarkupPortHook(ui, { deck: snapshot, slideId, stage, onDone: onClose });
  const index = snapshot.slides.findIndex(({ id }) => id === slideId);
  if (!AnnotationCanvas) return null;
  return <SlideModal ui={ui} title={t('Mark up slide {position}', { position: index + 1 })} onClose={onClose} className="jini-office-slide-tool-dialog is-markup">
    <div className="jini-office-slide-markup-head">
      <h2>{t('Mark up slide {position}', { position: index + 1 })}</h2>
      <p>{t('Draw, box or type on the slide, add a note, then send it to the assistant.')}</p>
    </div>
    <div className="jini-office-slide-markup-stage" ref={stage} style={{ width: 'min(760px, calc(100vw - 100px))', aspectRatio: `${slideSize.width} / ${slideSize.height}` }}>
      <AnnotationCanvas active port={port} toolbarHost={dock} onActiveChange={(active) => { if (!active) onClose(); }}>
        <HtmlSlideFrame ui={ui} bridge={bridge} deck={snapshot} index={index} />
      </AnnotationCanvas>
    </div>
    <div className="jini-office-slide-markup-dock" ref={setDock} />
    <div className="jini-office-slide-actions"><button type="button" className="jini-office-button" onClick={onClose}>{t('Close')}</button></div>
  </SlideModal>;
}

export function HtmlDeckTools({ ui, deck, bridge, write, disabled, slideId }: {
  deck: SlideDeck; bridge: DecksBridge; write: Write; disabled: boolean; slideId?: string;
} & { ui: DocumentsUi }) {
  const { useT, IconButton } = ui;
  const t = useT();
  const [open, setOpen] = useState<'style' | 'markup'>();
  return <>
    <IconButton label={t('Style guide')} icon="palette-line" disabled={disabled} onClick={() => setOpen('style')} />
    <IconButton label={t('Mark up slide')} icon="mark-pen-line" disabled={disabled || !slideId || !ui.AnnotationCanvas} onClick={() => setOpen('markup')} />
    {open === 'style' && <DeckStyleDialog ui={ui} deck={deck} write={write} onClose={() => setOpen(undefined)} />}
    {open === 'markup' && slideId && <SlideMarkupDialog ui={ui} bridge={bridge} deck={deck} slideId={slideId} onClose={() => setOpen(undefined)} />}
  </>;
}
