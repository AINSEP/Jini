/** One stroked path per name the word processor's toolbar asks for, on a 24 by 24 grid. */
const paths: Readonly<Record<string, string>> = {
  'arrow-go-back-line': 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2',
  'eye-line': 'M2 12c3-5 6-7 10-7s7 2 10 7c-3 5-6 7-10 7s-7-2-10-7zM12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z',
  'information-line': 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 11v6M12 7v1',
  'list-unordered': 'M9 6h11M9 12h11M9 18h11M4 6v.5M4 12v.5M4 18v.5',
  'quill-pen-line': 'M4 20l4-1L20 7l-3-3L5 16zM14 7l3 3',
  'save-line': 'M5 3h11l3 3v15H5zM8 3v5h7V3M8 21v-7h8v7',
  'chat-1-line': 'M4 4h16v13H11l-5 4v-4H4z',
  'emotion-line': 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM8 14c2 3 6 3 8 0M9 9v1M15 9v1',
  'file-list-2-line': 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  'font-color': 'M6 16l6-13l6 13M8.5 11h7M4 21h16',
  'font-size': 'M3 19l5-13l5 13M5 14h6M15 10h6M18 7v6',
  'font-size-2': 'M3 19l5-13l5 13M5 14h6M15 10h6',
  'format-clear': 'M6 5h13M13 5l-4 14M4 4l16 16',
  'layout-column-line': 'M4 4h16v16H4zM12 4v16',
  'line-height': 'M11 6h10M11 12h10M11 18h10M6 4v16M3 7l3-3l3 3M3 17l3 3l3-3',
  'more-2-line': 'M12 5v1M12 11.5v1M12 18v1',
  'pages-line': 'M8 3h11v14H8zM5 7v14h11',
  'paint-brush-line': 'M5 3h14v7H5zM9 3v4M12 10v4M10 14h4v7h-4z',
  'search-line': 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13zM15 15l6 6',
  'table-line': 'M3 4h18v16H3zM3 10h18M3 15h18M10 10v10',
  'zoom-in-line': 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13zM15 15l6 6M8 10.5h5M10.5 8v5',
};

/** Draws nothing for a name it does not know: the control around it already carries the label. */
export function DefaultGlyph({ name }: { name: string }) {
  const path = Object.hasOwn(paths, name) ? paths[name] : undefined;
  return <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{path && <path d={path} />}</svg>;
}
