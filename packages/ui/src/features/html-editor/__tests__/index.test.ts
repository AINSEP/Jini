import { describe, expect, it } from 'vitest';
import * as HtmlEditor from '../index.js';
import { detectEditorBlocks, findEditorBlockOpening, prepareEditorSource } from '../editor-blocks.js';
import { EditorSourceError, isEditorSourceError, registerProtectedElementType } from '../protected-elements.js';
import { serializeEditorSource } from '../editor-serialization.js';
import { InteractiveHtmlEditor } from '../react/components/InteractiveHtmlEditor.js';

describe('html-editor public entry', () => {
  it('re-exports exactly the implementations the `./html-editor` subpath documents', () => {
    expect(HtmlEditor).toMatchObject({
      InteractiveHtmlEditor,
      detectEditorBlocks, prepareEditorSource, findEditorBlockOpening,
      EditorSourceError, isEditorSourceError, registerProtectedElementType, serializeEditorSource,
    });
    expect(Object.keys(HtmlEditor).sort()).toEqual([
      'EditorSourceError', 'InteractiveHtmlEditor', 'detectEditorBlocks', 'findEditorBlockOpening',
      'isEditorSourceError', 'prepareEditorSource', 'registerProtectedElementType',
      'serializeEditorSource',
    ]);
  });
});
