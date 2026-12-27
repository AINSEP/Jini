import { deckTheme, isHtmlDeck } from '../../slides.js';
import { themes } from './slide-design.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** The theme picker, or for a designed HTML deck its style guide and markup buttons. */
export function DeckThemeControl({ useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { deck, pending, draft, setTheme } = useDeckEditorHook();
  const { ui, t, openTool } = useDeckInternalsHook();
  const { IconButton } = ui;
  const disabled = pending || Boolean(draft);
  if (isHtmlDeck(deck)) {
    return <>
      <IconButton className="jini-office-chrome-icon" label={t('Style guide')} icon="palette-line" disabled={disabled} onClick={() => openTool('style')} />
      <IconButton className="jini-office-chrome-icon" label={t('Mark up slide')} icon="mark-pen-line" disabled={disabled || !ui.AnnotationCanvas} onClick={() => openTool('markup')} />
    </>;
  }
  return <label className="jini-office-slide-theme">{t('Theme')}<select value={deck.theme} disabled={disabled}
    onChange={(event) => void setTheme(deckTheme.parse(event.currentTarget.value))}>
    {deckTheme.options.map((theme) => <option key={theme} value={theme}>{t(themes[theme].label)}</option>)}
  </select></label>;
}
