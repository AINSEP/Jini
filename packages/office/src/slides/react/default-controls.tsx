import type { DocumentsUi } from './ports.js';

/** 24×24 stroke paths for the icon names the editor uses, so no icon set is bundled. */
const paths: Record<string, string> = {
  'add-line': 'M12 5v14M5 12h14',
  'arrow-down-line': 'M12 5v14M6 13l6 6 6-6',
  'arrow-go-back-line': 'M9 4 4 9l5 5M4 9h10a6 6 0 0 1 0 12h-3',
  'arrow-left-line': 'M19 12H5M11 6l-6 6 6 6',
  'arrow-right-line': 'M5 12h14M13 6l6 6-6 6',
  'arrow-up-line': 'M12 19V5M6 11l6-6 6 6',
  'close-line': 'M6 6l12 12M18 6 6 18',
  'delete-bin-line': 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  'edit-line': 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  'file-copy-line': 'M9 9h11v11H9zM15 5V4H4v11h1',
  'file-pdf-2-line': 'M6 3h9l4 4v14H6zM14 3v5h5',
  'file-ppt-2-line': 'M6 3h9l4 4v14H6zM14 3v5h5',
  'file-text-line': 'M6 3h9l4 4v14H6zM9 11h7M9 15h7',
  'fullscreen-exit-line': 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  'fullscreen-line': 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  'group-line': 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19a6 6 0 0 1 12 0M16 5a3 3 0 0 1 0 6M17 13a6 6 0 0 1 4 6',
  'image-line': 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  'mark-pen-line': 'M4 20h7M14 4l6 6-9 9-6-6zM8 10l6 6',
  'more-2-line': 'M12 5h.01M12 12h.01M12 19h.01',
  'palette-line': 'M12 3a9 9 0 1 0 0 18c2 0 2-1 2-2s0-2 2-2h2c2 0 3-1 3-3 0-6-4-11-9-11zM7 11h.01M10 7h.01M15 7h.01',
  'play-line': 'M7 4v16l13-8z',
};

export const DefaultGlyph: DocumentsUi['Glyph'] = ({ name, size = 16, className }) => {
  const path = paths[name];
  if (!path) return null;
  return <svg aria-hidden="true" focusable="false" className={className} width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth={name === 'more-2-line' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
};

/** Draws the icon and names the button with its label; an unknown icon name shows the label. */
export const DefaultIconButton: DocumentsUi['IconButton'] = ({ label, icon, className, ...props }) =>
  <button {...props} type="button" aria-label={label} title={label}
    className={className ? `jini-office-default-icon-button ${className}` : 'jini-office-default-icon-button'}>
    {paths[icon] ? <DefaultGlyph name={icon} /> : label}
  </button>;

export const DefaultDialogClose: DocumentsUi['DialogX'] = ({ onClose, disabled, label }) =>
  <DefaultIconButton label={label ?? 'Close'} icon="close-line" disabled={disabled ?? false} onClick={onClose} />;

export const DefaultFileDropHint: DocumentsUi['FileDropHint'] = ({ label }) => <p>{label}</p>;

export const DefaultPageHeading: DocumentsUi['PageHeading'] = ({ title, actions }) =>
  <header className="jini-office-slide-toolbar"><h1>{title}</h1>{actions}</header>;

export const DefaultEmptyState: DocumentsUi['EmptyState'] = ({ title, hint }) => <section><h2>{title}</h2><p>{hint}</p></section>;
