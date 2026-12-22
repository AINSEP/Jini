import { useEffect, useRef, useState } from 'react';
import { prettifyHtml } from '@jini-ai/core/text';

function format({ html, maxLength }: { html: string; maxLength: number }): string {
  const formatted = prettifyHtml({ html });
  return formatted.length > maxLength ? html : formatted;
}

/** An HTML source box that shows its markup indented. Only typing changes the saved HTML. */
export function SlideCodeField({ label, value, maxLength, rows, onChange }: {
  label: string; value: string; maxLength: number; rows: number; onChange: (html: string) => void;
}) {
  const [text, setText] = useState(() => format({ html: value, maxLength }));
  const known = useRef(value);
  useEffect(() => {
    if (value === known.current) return;
    known.current = value;
    setText(format({ html: value, maxLength }));
  }, [value, maxLength]);
  return <label>{label}<textarea className="jini-office-slide-code" value={text} maxLength={maxLength} rows={rows} spellCheck={false} wrap="off"
    onBlur={() => setText((current) => format({ html: current, maxLength }))}
    onChange={(event) => {
      known.current = event.currentTarget.value;
      setText(known.current);
      onChange(known.current);
    }} /></label>;
}
