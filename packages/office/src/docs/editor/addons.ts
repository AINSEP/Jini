import { Extension, InputRule, mergeAttributes, type AnyExtension } from '@tiptap/core';
import { Audio } from '@tiptap/extension-audio';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { DragHandle } from '@tiptap/extension-drag-handle';
import { gitHubEmojis } from '@tiptap/extension-emoji';
import { FileHandler } from '@tiptap/extension-file-handler';
import { FindAndReplace } from '@tiptap/extension-find-and-replace';
import { InvisibleCharacters } from '@tiptap/extension-invisible-characters';
import { Mathematics } from '@tiptap/extension-mathematics';
import { Mention } from '@tiptap/extension-mention';
import { TableKit } from '@tiptap/extension-table';
import { TableOfContents, type TableOfContentData } from '@tiptap/extension-table-of-contents';
import { Twitch } from '@tiptap/extension-twitch';
import { Typography } from '@tiptap/extension-typography';
import { UniqueID } from '@tiptap/extension-unique-id';
import { Youtube } from '@tiptap/extension-youtube';
import { Focus, Placeholder, Selection } from '@tiptap/extensions';
import { PluginKey } from '@tiptap/pm/state';
import Suggestion from '@tiptap/suggestion';
import { common, createLowlight } from 'lowlight';
import { allowedAudio, allowedEmbed } from '../embeds.js';
import { suggestionList, type SuggestItem } from './suggest.js';

export const codeLanguages = Object.keys(common).sort();

export type MentionNames = readonly string[] | (() => readonly string[]);

/** What the add-ons read while the editor is open. A ref, so a change does not rebuild the editor. */
export type AddonSettings = {
  typography: boolean;
  mentions?: MentionNames | undefined;
  twitchParent?: string | undefined;
  translate: (key: string) => string;
  insertImages: (files: File[], position: number) => void;
  outline: (items: TableOfContentData) => void;
};

const videoFrame = (attributes: Record<string, unknown>) => ({
  src: attributes['src'], width: attributes['width'], height: attributes['height'], allowfullscreen: 'true',
});

/** A video node only ever holds the one player address its host allows. */
function video(extension: typeof Youtube | typeof Twitch, kind: 'youtube' | 'twitch', wrapper: string, parent: () => string | undefined) {
  return (extension as typeof Youtube).extend({
    parseHTML: () => [{ tag: `div[${wrapper}] iframe`, getAttrs: (element: HTMLElement) => {
      const embed = allowedEmbed(element.getAttribute('src'), parent());
      return embed?.kind === kind ? { src: embed.src } : false;
    } }],
    renderHTML({ HTMLAttributes }) {
      return ['div', { [wrapper]: '' }, ['iframe', videoFrame(HTMLAttributes)]];
    },
  });
}

const SafeAudio = Audio.extend({
  parseHTML: () => [{ tag: 'audio[src]', getAttrs: (element: HTMLElement) => {
    const src = allowedAudio(element.getAttribute('src'));
    return src ? { src } : false;
  } }],
  renderHTML: ({ HTMLAttributes }) => ['audio', mergeAttributes(HTMLAttributes, { controls: 'true' })],
});

function emojiItems(query: string): SuggestItem[] {
  const wanted = query.toLowerCase();
  if (!wanted) return [];
  return gitHubEmojis.filter(item => item.emoji && item.shortcodes.some(code => code.startsWith(wanted))).slice(0, 8)
    .map(item => ({ label: `${item.emoji} :${item.shortcodes[0]}:`, value: item.emoji! }));
}

// An emoji goes in as plain text, so every format and command reads it without a new kind of content.
function emojiShortcodes(settings: { current: AddonSettings }) {
  return Extension.create({
    name: 'emojiShortcodes',
    addProseMirrorPlugins() {
      return [Suggestion<SuggestItem>({
        editor: this.editor, char: ':', pluginKey: new PluginKey('emojiShortcodes'),
        items: ({ query }) => emojiItems(query),
        render: suggestionList(() => settings.current.translate('Emoji')),
        command: ({ editor, range, props }) => { editor.chain().focus().insertContentAt(range, [{ type: 'text', text: props.value }]).run(); },
      })];
    },
    addInputRules() {
      return [new InputRule({ find: /:([a-z0-9_+-]+):$/u, handler: ({ state, range, match }) => {
        const emoji = gitHubEmojis.find(item => item.shortcodes.includes(match[1]!))?.emoji;
        if (!emoji) return null;
        state.tr.insertText(emoji, range.from, range.to);
        return undefined;
      } })];
    },
  });
}

/** Smart quotes and dashes, which a person can turn off while the editor is open. */
function typography(settings: { current: AddonSettings }) {
  return Typography.extend({
    addInputRules() {
      return (this.parent?.() ?? []).map(rule => new InputRule({ find: rule.find, undoable: rule.undoable,
        handler: props => settings.current.typography ? rule.handler(props) : null }));
    },
  });
}

/** Names are offered only when the host supplies them. Saved mentions are read either way. */
function mention(settings: { current: AddonSettings }) {
  const names = () => {
    const supplied = settings.current.mentions;
    return typeof supplied === 'function' ? supplied() : supplied ?? [];
  };
  return Mention.configure({
    suggestion: {
      char: '@',
      allow: () => names().length > 0,
      items: ({ query }) => names().filter(name => name.toLowerCase().includes(query.toLowerCase())).slice(0, 8)
        .map(name => ({ label: name, value: name, id: name })),
      render: suggestionList(() => settings.current.translate('Mention')),
    },
  });
}

// Anchors and node ids are for the open editor only. Saved documents stay as they were.
function withoutMarkup(extension: typeof UniqueID, name?: string) {
  const quiet = extension.extend({
    addGlobalAttributes() {
      return (this.parent?.() ?? []).map(group => ({ ...group,
        attributes: Object.fromEntries(Object.entries(group.attributes ?? {}).map(([key, attribute]) => [key, { ...attribute, renderHTML: () => ({}) }])) }));
    },
  });
  // A second name keeps the outline apart from the document's own table of contents node.
  return name ? quiet.extend({ name }) : quiet;
}

function dragGrip(settings: { current: AddonSettings }) {
  return DragHandle.configure({ render: () => {
    const grip = document.createElement('div');
    grip.className = 'jini-office-docs-drag-handle';
    grip.title = settings.current.translate('Drag to move');
    grip.textContent = '⠿';
    // The extension shows it beside the block under the pointer.
    grip.style.visibility = 'hidden';
    return grip;
  } });
}

const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Every add-on beyond the starter set, in one place. */
export function addons(settings: { current: AddonSettings }): AnyExtension[] {
  const parent = () => settings.current.twitchParent;
  return [
    TableKit.configure({ table: { resizable: true } }),
    CodeBlockLowlight.configure({ lowlight: createLowlight(common) }),
    Details.configure({ persist: true }), DetailsSummary, DetailsContent,
    Mathematics.configure({ katexOptions: { throwOnError: false } }),
    video(Youtube, 'youtube', 'data-youtube-video', parent).configure({ nocookie: true, addPasteHandler: false }),
    video(Twitch as unknown as typeof Youtube, 'twitch', 'data-twitch-video', parent).configure({ addPasteHandler: false }),
    SafeAudio.configure({ allowBase64: false }),
    mention(settings), emojiShortcodes(settings), typography(settings),
    FindAndReplace.configure({ searchDebounceMs: 0, injectCSS: false }),
    InvisibleCharacters.configure({ visible: false, injectCSS: false }),
    withoutMarkup(TableOfContents as unknown as typeof UniqueID, 'documentOutline')
      .configure({ onUpdate: (items: TableOfContentData) => settings.current.outline(items) } as never) as never,
    withoutMarkup(UniqueID).configure({ types: ['paragraph', 'heading', 'blockquote', 'codeBlock'] }),
    dragGrip(settings),
    Placeholder.configure({ placeholder: () => settings.current.translate('Type / for commands') }),
    Focus.configure({ className: 'has-focus', mode: 'shallowest' }),
    Selection,
    FileHandler.configure({
      allowedMimeTypes: imageTypes,
      onDrop: (_editor, files, position) => settings.current.insertImages(files, position),
      onPaste: (editor, files) => settings.current.insertImages(files, editor.state.selection.from),
    }),
  ] as AnyExtension[];
}
