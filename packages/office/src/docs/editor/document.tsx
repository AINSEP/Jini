import { imageSizeVars } from '../asset-ref.js';
import { EditorCopy } from './copy.js';
import { useSession, type SessionHooks } from './session.js';
import { DocMenuRow, EditingTools, ImageUpload, ImportInput, menusFor, PageArea, StatusBar } from './shell.js';
import type { DocsChrome } from './menus.js';
import type { Props } from './word-editor.js';

export type { WordProcessorHandle } from './word-editor.js';

const noChrome: DocsChrome = {};

export function WordProcessor({ useWordEditorHook, useDocumentHandleHook, useEditorStateHook, useSessionHook = useSession, ...props }:
  Props & SessionHooks & { useSessionHook?: typeof useSession }) {
  const { chrome = noChrome, Glyph, readOnly } = props;
  const session = useSessionHook(props, { useWordEditorHook, useDocumentHandleHook, useEditorStateHook });
  const { editor, editing, setup, translate, view, maxImageBytes } = session;
  const menus = menusFor({ session, chrome });
  return <EditorCopy.Provider value={translate}><div ref={session.anchor} className="jini-office-docs jini-office-docs-editor jini-office-docs-word-processor" data-paged={view.paged}
    data-paper={setup.size} data-orientation={setup.orientation} data-margin={setup.margin} data-focus={view.focusBlock} data-viewing={session.locked}
    style={{ '--jini-office-docs-page-break-label': JSON.stringify(translate('Page break')) } as React.CSSProperties}>
    <DocMenuRow session={session} Glyph={Glyph} chrome={chrome} menus={menus} readOnly={Boolean(readOnly)} />
    {editor && editing && <>
      <EditingTools session={session} Glyph={Glyph} editor={editor} plusItems={menus[2]?.items ?? []} />
      <ImageUpload editor={editor} input={session.upload} t={translate} maxBytes={maxImageBytes} />
    </>}
    {session.dropIssue && <span role="alert">{translate(session.dropIssue, imageSizeVars(maxImageBytes))}</span>}
    <ImportInput input={session.importInput} t={translate} chosen={chrome.importFile} />
    <PageArea session={session} Glyph={Glyph} />
    <StatusBar session={session} Glyph={Glyph} />
  </div></EditorCopy.Provider>;
}
