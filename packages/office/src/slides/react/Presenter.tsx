import type { DocumentsUi } from './ports.js';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { DecksBridge, SlideDeck } from '../../slides.js';
import { SlideNav } from './DeckEmbed.js';
import { SlideModal } from './SlideModal.js';
import { useEditorFullscreen } from './fullscreen.js';
import { SlidePreview } from './SlidePreview.js';

function keyDestination(event: KeyboardEvent<HTMLDialogElement>, index: number, count: number) {
  switch (event.key) {
    case 'ArrowRight':
    case 'PageDown': return index + 1;
    case ' ': return event.target instanceof HTMLButtonElement ? undefined : index + 1;
    case 'ArrowLeft':
    case 'PageUp': return index - 1;
    case 'Home': return 0;
    case 'End': return count - 1;
  }
}

function ElapsedTime({ ui }: { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const [started] = useState(Date.now);
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return <p className="jini-office-slide-timer" aria-label={t('Elapsed time')}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</p>;
}

function boundedPosition(selected: { startIndex: number; position: number }, startIndex: number, count: number) {
  // A changed presentation route should show its requested slide on the first render.
  return Math.min(selected.startIndex === startIndex ? selected.position : startIndex, count - 1);
}

function fullscreenLabel(fullscreen: boolean) {
  return fullscreen ? 'Exit full screen' : 'Full screen';
}

/** What only the speaker sees: elapsed time, the next slide and the notes. */
function PresenterNotes({ ui, bridge, deck, index, hidden }: {
  ui: DocumentsUi; bridge: DecksBridge; deck: SlideDeck; index: number; hidden: boolean;
}) {
  const { useT } = ui;
  const t = useT();
  const { notes } = deck.slides[index]!.content;
  const next = deck.slides[index + 1]?.content;
  return <aside hidden={hidden} aria-label={t('Presenter notes')}>
    <ElapsedTime ui={ui} />
    <h3>{t('Next slide')}</h3>
    {next ? <SlidePreview ui={ui} bridge={bridge} content={next} theme={deck.theme} deck={deck} index={index + 1} /> : <p>{t('End of deck')}</p>}
    <h3>{t('Speaker notes')}</h3>
    <p className="jini-office-slide-notes">{notes || t('No speaker notes.')}</p>
  </aside>;
}

export function Presenter({ ui, useFullscreenHook = ui.useFullscreen ?? useEditorFullscreen, deck, bridge, startIndex, audience, onMode, onClose }: {
  deck: SlideDeck; bridge: DecksBridge; startIndex: number; audience: boolean;
  onMode: (slideId: string, mode: 'presenter' | 'audience') => void; onClose: () => void;
} & { ui: DocumentsUi; useFullscreenHook?: typeof useEditorFullscreen }) {
  const { useT, pageEntity, IconButton } = ui;
  const t = useT();
  const { fullscreen, toggle } = useFullscreenHook();
  const [selected, setSelected] = useState({ startIndex, position: startIndex });
  if (selected.startIndex !== startIndex) setSelected({ startIndex, position: startIndex });
  const index = boundedPosition(selected, startIndex, deck.slides.length);
  const select = (next: number) => setSelected({ startIndex, position: Math.max(0, Math.min(deck.slides.length - 1, next)) });
  const { id, content: current } = deck.slides[index]!;
  // Focus the slide, not a button, so Space advances on opening and after switching views.
  const slide = useRef<HTMLDivElement>(null);
  useEffect(() => { slide.current?.focus(); }, [audience]);
  return <SlideModal ui={ui} title={t('Presenter view · {title}', { title: deck.title })} onClose={onClose} closeButton={false}
    className={audience ? 'jini-office-slide-presenter is-audience' : 'jini-office-slide-presenter'}
    onKeyDown={(event) => {
      const destination = keyDestination(event, index, deck.slides.length);
      if (destination !== undefined) { event.preventDefault(); select(destination); }
    }}>
    <div className="jini-office-slide-dialog-header jini-office-slide-presenter-toolbar" data-fullscreen>
      <h2 title={deck.title}>{deck.title}</h2>
      <SlideNav ui={ui} index={index} count={deck.slides.length} select={select} />
      <div className="jini-office-slide-presenter-actions">
        <IconButton label={audience ? t('Presenter view') : t('Audience view')} icon={audience ? 'file-text-line' : 'group-line'}
          onClick={() => onMode(id, audience ? 'presenter' : 'audience')} />
        <IconButton label={t(fullscreenLabel(fullscreen))} icon={fullscreen ? 'fullscreen-exit-line' : 'fullscreen-line'} onClick={toggle} />
        <IconButton label={t('Exit presentation')} icon="close-line" onClick={onClose} />
      </div>
    </div>
    <div className="jini-office-slide-presenter-body" data-audience={audience ? 'true' : undefined}>
      <div ref={slide} tabIndex={0} role="region" aria-label={t('Current slide')}
        {...pageEntity({ kind: 'slide', id, parentId: deck.id, page: index + 1, revision: deck.revision, title: current.title }, true)}>
        <SlidePreview ui={ui} bridge={bridge} content={current} theme={deck.theme} deck={deck} index={index} />
      </div>
      <PresenterNotes ui={ui} bridge={bridge} deck={deck} index={index} hidden={audience} />
    </div>
  </SlideModal>;
}
