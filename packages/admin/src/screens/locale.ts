import { createDictionaryTranslator, mergeLocaleOverlays, type LocaleDictionary } from '@jini-ai/core/text';
import { commonCopy, selected } from '../locales/load.js';
import { postsLoaders } from '../locales/posts.js';
import { bindSecurityDictionary } from '../security/security-binding.js';
import { dialog as englishDialog } from '../locales/security/en.js';
import { securityLoaders } from '../locales/security.js';
import { sharedLoaders } from '../locales/shared.js';
import { dockLoaders } from '../locales/dock.js';
import { bindChatCopy, hostCopy } from '../locales/dock-copy.js';
import { loadPluginsDictionary } from './plugins/plugins-i18n-load.js';

type Copy = Record<string, string>;
type Posts = Record<keyof typeof import('../locales/posts/es.js'), Copy>;

function postsBlock(copy: Posts): Copy {
  return {
    ...copy.POSTS_LIST_I18N, ...copy.POSTS_LIST_SORT_I18N, ...copy.POSTS_TRASH_DIALOG_I18N,
    ...copy.POSTS_EDITOR_HEADER_I18N, ...copy.POSTS_DOCUMENT_TOOLS_I18N, ...copy.POSTS_SAVE_FEEDBACK_I18N,
    ...copy.POSTS_SAVE_CONFLICT_I18N, ...copy.POSTS_ERRORS_I18N, ...copy.POSTS_SETTINGS_DIALOG_I18N,
    ...copy.POSTS_TOOLBAR_MARKS_I18N, ...copy.POSTS_TOOLBAR_BLOCKS_I18N, ...copy.POSTS_TOOLBAR_STYLE_I18N,
    ...copy.POSTS_URL_DIALOG_I18N, ...copy.POSTS_SLUG_COLLISION_I18N, ...copy.POSTS_TEMPLATE_PREVIEW_I18N,
  };
}

/** Await the selected common words before mounting, then load each screen with its route.
 * English source strings remain usable when a translation is absent or fails to load.
 * @complexity O(keys in the selected language and requested screens). */
export async function loadAdminLocale({ locale }: { locale: string }, _options = {}) {
  const commonDictionary = await commonCopy(locale);
  const translate = (featureDictionary: LocaleDictionary) =>
    createDictionaryTranslator({ featureDictionary }, { commonDictionary });
  return {
    commonDictionary,
    plugins: ({ productName }: { productName: string }) => loadPluginsDictionary({ locale, commonDictionary, productName }),
    async posts({ editorFailureDictionary = {}, productEntries = {} }: {
      editorFailureDictionary?: LocaleDictionary; productEntries?: LocaleDictionary;
    } = {}) {
      const copy = await selected<Posts>(postsLoaders, locale);
      const dictionary = mergeLocaleOverlays({ base: copy ? { [locale]: postsBlock(copy) } : {} },
        { overlays: [editorFailureDictionary, productEntries] });
      return { dictionary, t: translate(dictionary) };
    },
    async security({ productName }: { productName: string }) {
      const copy = await selected<{ security: Copy; dialog: typeof englishDialog }>(securityLoaders, locale);
      const dialogs = { en: englishDialog, ...(copy && { [locale]: copy.dialog }) };
      return bindSecurityDictionary({ dictionary: copy ? { [locale]: copy.security } : {}, dialogs }, { commonDictionary, productName });
    },
    async shared() {
      const copy = await selected<{ shared: Copy }>(sharedLoaders, locale);
      return translate(copy ? { [locale]: copy.shared } : {});
    },
    async dock(input: Omit<Parameters<typeof bindChatCopy>[1], 'locale'>) {
      const copy = await selected<{ chat: Copy; dock: Copy }>(dockLoaders, locale);
      const translateDock = translate(copy ? { [locale]: copy.dock } : {});
      return {
        t: ({ key }: { key: string }) => hostCopy({ dictionary: input.hostDictionary, locale, key }) ?? translateDock({ locale, key }),
        chatI18n: bindChatCopy(copy ? { [locale]: copy.chat } : {}, { ...input, locale }),
      };
    },
  };
}
