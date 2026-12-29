import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';

/**
 * The input laid over text that cannot be edited in place. Enter or Escape closes it; multiline text keeps Enter.
 * `wraps` draws a single-line value from the top and wrapped, as the text under it is.
 */
export function TypingField({ label, value, multiline, wraps, style, onChange, onClose }: {
  label: string; value: string; multiline: boolean; wraps?: boolean | undefined; style: CSSProperties;
  onChange(value: string): void; onClose(): void;
}) {
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    // The caret goes after the words, so a first keystroke adds to them instead of replacing them.
    field.current?.focus?.();
    field.current?.setSelectionRange?.(field.current.value.length, field.current.value.length);
  }, []);
  const Tag = multiline || wraps ? 'textarea' : 'input';
  // Grows with its words: an input that scrolls shows only some of them. Sizes given in CSS units are left alone.
  useLayoutEffect(() => {
    const box = field.current;
    const side = Tag === 'input' ? 'width' : 'height';
    const base = style[side];
    if (!box || typeof base !== 'number') return;
    box.style[side] = `${base}px`;
    const overflow = Tag === 'input' ? box.scrollWidth - box.clientWidth : box.scrollHeight - box.clientHeight;
    if (overflow > 0) box.style[side] = `${(Tag === 'input' ? box.offsetWidth + 4 : box.offsetHeight) + overflow}px`;
    // A grown input moves left rather than run off the slide.
    const room = box.offsetParent?.clientWidth;
    if (room && typeof style.left === 'number') box.style.left = `${Math.max(0, Math.min(style.left, room - box.offsetWidth))}px`;
  }, [Tag, value, style]);
  return <Tag ref={field} className="jini-office-slide-typing-field" aria-label={label} value={value} style={style}
    onChange={(event) => onChange(multiline ? event.currentTarget.value : event.currentTarget.value.replace(/[\r\n]+/gu, ' '))} onBlur={onClose}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' && (event.key !== 'Enter' || multiline || event.nativeEvent.isComposing)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }} />;
}
