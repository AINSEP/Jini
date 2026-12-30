import type { DocumentsUi } from './ports.js';
import { useState, type ReactNode } from 'react';
import { slideContent, type DeckTheme, type SlideContent } from '../../slides.js';
import { writeField, type TextField } from '../typed-text.js';
import type { SlideTyping } from './EditableHtmlSlide.js';
import { slideFont, slideHeight, slideWidth, textFields, themes, type SlideField } from './slide-design.js';
import { TypingField } from './TypingField.js';

const multiline = (field: TextField) => field === 'subtitle' || field.endsWith('.text');

const fieldNames: Record<string, string> = {
  title: 'Slide title', subtitle: 'Subtitle', 'left.heading': 'Left heading', 'left.text': 'Left text',
  'right.heading': 'Right heading', 'right.text': 'Right text',
};

const percent = (part: number, whole: number) => `${part / whole * 100}%`;
const place = ({ box }: SlideField) => ({
  left: percent(box.x, slideWidth), top: percent(box.y, slideHeight),
  width: percent(box.w, slideWidth), height: percent(box.h, slideHeight),
});

/** Click-to-type over a canvas-drawn structured slide. Typing changes the field; the canvas redraws beneath. */
export function CanvasTyping({ ui, content, theme, typing, children }: {
  content: SlideContent; theme: DeckTheme; typing: SlideTyping; children: ReactNode;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const [open, setOpen] = useState<TextField>();
  const name = (field: TextField) => {
    const key = fieldNames[field];
    return key ? t(key) : `${t('Bullet')} ${Number(field.slice('bullets.'.length)) + 1}`;
  };
  return <div className="jini-office-slide-typing-canvas">
    {children}
    {textFields(content, theme).map((entry) => open === entry.field
      ? <TypingField key={entry.field} label={name(entry.field)} value={entry.value} multiline={multiline(entry.field)} wraps
        style={{ ...place(entry), fontSize: `${entry.style.size / slideWidth * 100}cqw`, fontWeight: entry.style.bold ? 'bold' : 'normal', fontFamily: slideFont,
          color: entry.style.color, background: themes[theme].background }}
        onChange={(value) => {
          const next = writeField(content, entry.field, value);
          if (slideContent.safeParse(next).success) typing.edit(next);
        }}
        onClose={() => setOpen(undefined)} />
      : <button key={entry.field} type="button" className="jini-office-slide-typing-target" style={place(entry)}
        aria-label={`${t('Edit')} ${name(entry.field)}`} disabled={typing.disabled} onClick={() => setOpen(entry.field)} />)}
  </div>;
}
