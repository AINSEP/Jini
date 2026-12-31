
export const COLLECTIONS_LIST_I18N = {
    Content: "コンテンツ",
    Collections: "コレクション",
    "Content types you define, each with its own set of entries.":
      "定義したコンテンツタイプ。それぞれが独自のエントリ一式を持ちます。",
    "New content type": "新規コンテンツタイプ",
    Key: "キー",
    Fields: "フィールド",
    "Queryable fields": "クエリ可能なフィールド",
    Entries: "エントリ",
    "Manage entries": "エントリを管理",
    "No Collections yet.": "コレクションはまだありません。",
    "Create your first content type to start adding entries.":
      "最初のコンテンツタイプを作成して、エントリの追加を始めましょう。",
    Deprecate: "非推奨にする",
    Delete: "完全に削除",
    Reactivate: "再有効化",
    "Deprecate content type": "コンテンツタイプを非推奨にする",
    "Delete content type": "コンテンツタイプを完全に削除する",
    "Actions for content type \"{label}\"": "コンテンツタイプ\"{label}\"の操作",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "フィールド",
    Required: "必須",
    "Use for filtering and sorting": "絞り込みと並べ替えに使用",
    "Remove field": "フィールドを削除",
    "Add field": "フィールドを追加",
    "Create content type": "コンテンツタイプを作成",
    "Edit fields —": "フィールドを編集 —",
    "Save fields": "フィールドを保存",
    "Edit fields": "フィールドを編集",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "このコレクション内のすべての\"{label}\"エントリ。",
    "New entry": "新規エントリ",
    "No entries yet in {label}.": "{label}にはまだエントリがありません。",
    "Edit {label} entry": "{label}エントリを編集",
    "New {label} entry": "新規{label}エントリ",
    "Update this entry's title, fields, and body.": "このエントリのタイトル、フィールド、本文を更新します。",
    "Entry title": "エントリのタイトル",
    Publish: "公開",
    Unpublish: "公開を取り消す",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "エントリの読み込みに失敗しました",
    "failed to load content types": "コンテンツタイプの読み込みに失敗しました",
    "failed to load entry": "エントリの読み込みに失敗しました",
    "save failed": "保存に失敗しました",
    "Fix the invalid JSON before saving.": "保存する前に無効なJSONを修正してください。",
    "Failed to create content type": "コンテンツタイプの作成に失敗しました",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "キーは小文字で始め、小文字、数字、アンダースコアのみを使用してください（最大64文字）。",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "フィールド名は小文字で始め、小文字、数字、アンダースコアのみを使用してください。",
    "Label is required.": "ラベルは必須です。",
    "At least one field is required.": "少なくとも1つのフィールドが必要です。",
    "Failed to update fields": "フィールドの更新に失敗しました",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "埋め込み", "Copy embed code": "埋め込みコードをコピー", Copied: "コピーしました" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "エントリを読み込み中…", 'Unknown content type "{contentTypeKey}".': '不明なコンテンツタイプ「{contentTypeKey}」です。', "Entry slug": "エントリのスラッグ", "Loading entry…": "エントリを読み込み中…", "Entry not found.": "エントリが見つかりません。", Formatting: "書式", "Choose only the fields you need to filter or sort by.": "絞り込みや並べ替えに必要なフィールドだけを選択してください。", "e.g. {example}": "例：{example}", "e.g. Recipe": "例：レシピ", "Remove this field from the new content type": "新しいコンテンツタイプからこのフィールドを削除", "Remove this field from this content type": "このコンテンツタイプからこのフィールドを削除", "Loading content types…": "コンテンツタイプを読み込み中…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
