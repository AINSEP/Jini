import { useContext, useState, type ReactNode, type RefObject } from 'react';
import { EditorContent, useEditorState, type Editor } from '@tiptap/react';
import { ChromeMenu } from '../../core/chrome/menu.js';
import { IconButton, MenuRow, ToolRow } from '../../core/chrome/rows.js';
import { imageSizeVars, imageTooLarge } from '../asset-ref.js';
import { EditorCopy } from './copy.js';
import { embeddedImage } from './images.js';
import { FindFields } from './find-replace.js';
import { documentMenus, type DocsChrome } from './menus.js';
import { Outline, Rulers } from './page.js';
import { SimpleMenus, toolbarItems } from './simple-controls.js';
import { ToolMenu } from './tool-primitives.js';
import type { EditorTranslate } from './presentation-types.js';
import type { EditorIcon } from './toolbar.js';
import type { Session } from './session.js';
import { PageSetupMenu, PaintFormat, ViewMenu } from './word-tools.js';
import { emptyTopLine, PlusMenu } from './word-editor.js';

type Shell = { session: Session; Glyph: EditorIcon; chrome: DocsChrome };

export function menusFor({ session, chrome }: Omit<Shell, 'Glyph'>) {
  const { editor, translate, editing, image, anchor, paint, view, settings, history, importInput } = session;
  if (!editor) return [];
  return documentMenus({ editor, t: translate, chrome, editing, image, anchor, paint, toggles: view.toggles,
    mentions: settings.current.mentions, twitchParent: session.twitchParent, history, pickImport: () => importInput.current?.click() });
}

export function DocMenuRow({ session, Glyph, chrome, menus, readOnly }: Shell & { menus: ReturnType<typeof menusFor>; readOnly: boolean }) {
  const { translate, view } = session;
  const action = (key: string, icon: string, run: (() => void) | undefined, pressed?: boolean) => run
    && <IconButton label={translate(key)} pressed={pressed} onClick={run}><Glyph name={icon} /></IconButton>;
  const suggestion = chrome.suggestion;
  return <MenuRow label={translate('Document menu')} backLabel={translate('Back')} menus={menus} status={chrome.status}>
    {action('Undo saved edit', 'arrow-go-back-line', chrome.undoSaved)}
    {suggestion && action('Suggestion mode', 'quill-pen-line', suggestion.toggle, suggestion.pressed)}
    {action('Save document', 'save-line', chrome.save)}
    {action('File details', 'information-line', chrome.details)}
    {action('Viewing mode', 'eye-line', readOnly ? undefined : () => view.setViewing(!view.viewing), view.viewing)}
    {chrome.slot}
  </MenuRow>;
}

/** The toolbar and the menus that float over the text. Drawn only while the document can be edited. */
export function EditingTools({ session, Glyph, editor, plusItems }: Omit<Shell, 'chrome'> & { editor: Editor; plusItems: ReturnType<typeof menusFor>[number]['items'] }) {
  const { translate, image, anchor, history, paint, view } = session;
  const items = toolbarItems({ editor, Glyph, image, anchor, history, t: translate, paint: <PaintFormat Glyph={Glyph} paint={paint} />, extras: [
    { key: 'find', node: <ToolMenu label="Find and replace" icon={<Glyph name="search-line" />}><FindFields editor={editor} /></ToolMenu> },
    { key: 'setup', node: <PageSetupMenu editor={editor} Glyph={Glyph} /> },
    { key: 'view', node: <ViewMenu Glyph={Glyph} zoom={view.zoom} setZoom={view.setZoom} toggles={view.toggles} /> },
  ] });
  return <>
    <ToolRow label={translate('Formatting')} moreLabel={translate('More tools')} moreIcon={<Glyph name="more-2-line" />} items={items} />
    <SimpleMenus editor={editor} />
    <PlusMenu editor={editor} pluginKey="jiniOfficePlus" options={{ placement: 'left', offset: 8 }}
      shouldShow={({ editor: current }) => current.isEditable && current.view.hasFocus() && emptyTopLine(current as Editor)}>
      <ChromeMenu label={translate('Insert block')} trigger="+" backLabel={translate('Back')} items={plusItems} />
    </PlusMenu>
  </>;
}

export function PageArea({ session, Glyph }: Omit<Shell, 'chrome'>) {
  const { editor, translate, view, outline, page, setup } = session;
  return <div className="jini-office-docs-word-body">
    {view.outlineOpen && editor && <Outline editor={editor} items={outline} />}
    <div className="jini-office-docs-word-canvas">
      <span className="jini-office-docs-outline-toggle"><IconButton label={translate('Document outline')} pressed={view.outlineOpen}
        onClick={() => view.setOutlineOpen(!view.outlineOpen)}><Glyph name="list-unordered" /></IconButton></span>
      <div className="jini-office-docs-word-sheet">
        {view.paged && <Rulers page={page} zoom={view.zoom} setup={`${setup.size}:${setup.orientation}:${setup.margin}`} />}
        <div className="jini-office-docs-word-zoom" style={{ "--jini-office-docs-zoom": view.zoom / 100 } as React.CSSProperties}><EditorContent className="jini-office-docs-editable" editor={editor} /></div>
      </div>
    </div>
  </div>;
}

export function ImportInput({ input, t, chosen }: { input: RefObject<HTMLInputElement | null>; t: EditorTranslate; chosen: ((file: File) => void) | undefined }) {
  if (!chosen) return null;
  return <input hidden ref={input} type="file" accept=".doc,.docx,.md,.txt" aria-label={t('Choose a Word, Markdown or text file')}
    onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) chosen(file); }} />;
}

export function StatusBar({ session, Glyph }: Omit<Shell, 'chrome'>): ReactNode {
  const { editor, translate, view } = session;
  return <footer className="jini-office-docs-word-status">
    {editor && <WordCount editor={editor} />}
    <button className="jini-office-docs-simple-tool" type="button" aria-label={translate('Page view')} title={translate('Page view')} aria-pressed={view.paged} onClick={() => view.setPaged(!view.paged)}>
      <Glyph name="file-list-2-line" />
    </button>
  </footer>;
}

export function ImageUpload({ editor, input, t, maxBytes }: { editor: Editor; t: EditorTranslate; maxBytes: number; input: React.RefObject<HTMLInputElement | null> }) {
  const [issue, showIssue] = useState('');
  const insert = async (image?: File) => {
    if (!image) return;
    if (image.size > maxBytes) return showIssue(imageTooLarge);
    const field = input.current;
    const isCurrent = () => field !== null && input.current === field && !editor.isDestroyed;
    try {
      const src = await embeddedImage(image, maxBytes);
      if (!isCurrent()) return;
      editor.chain().focus().setImage({ src, alt: image.name }).run();
      showIssue('');
    } catch (error) {
      // Only our typed errors carry a message meant for people; platform errors have numeric codes or none.
      const typed = error instanceof Error && 'code' in error && typeof error.code === 'string';
      if (isCurrent()) showIssue(typed ? error.message : 'Could not read the image.');
    }
  };
  return <>
    <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label={t('Choose image')}
      onChange={(event) => { void insert(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
    {issue && <span role="alert">{t(issue, imageSizeVars(maxBytes))}</span>}
  </>;
}

function WordCount({ editor, useEditorStateHook = useEditorState }: { editor: Editor; useEditorStateHook?: typeof useEditorState }) {
  const text = useEditorStateHook({ editor, selector: ({ editor: current }) => current.getText().trim() });
  const words = text.match(/\S+/gu)?.length ?? 0;
  const characters = [...text].length;
  const t = useContext(EditorCopy);
  return <span>{t(words === 1 ? '{count} word' : '{count} words', { count: words })} · {t(characters === 1 ? '{count} character' : '{count} characters', { count: characters })}</span>;
}

