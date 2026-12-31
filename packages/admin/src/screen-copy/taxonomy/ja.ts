
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "分類はまだありません",
    "Copy HTML embed": "HTML埋め込みコードをコピー",
    "Copied!": "コピーしました！",
    "Could not copy embed": "埋め込みコードをコピーできませんでした",
    Content: "コンテンツ",
    "Categories & Tags": "カテゴリーとタグ",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "タクソノミーと用語でコンテンツを整理します — カテゴリー、タグ、および定義した任意のカスタム階層。",
    "New taxonomy": "新規タクソノミー",
    "+ Add term": "+ 用語を追加",
    "New term in {name}": "{name} に新規用語を追加",
    "Term name": "用語名",
    "(top level)": "(トップレベル)",
    "Add term": "用語を追加",
    Hierarchical: "階層構造",
    "Create taxonomy": "タクソノミーを作成",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "他の用語に統合",
    "Choose a term…": "用語を選択…",
    "Planning…": "計画中…",
    "Plan merge": "統合を計画",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "これにより、重複するコンテンツの割り当て {count} 件が対象の用語に移動し、",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "と統合されます。確定すると一回限りの実行トークンが発行されます — まだ統合は実行されていません。",
    "Confirming…": "確定中…",
    "Confirm merge": "統合を確定",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "確定しました。実行すると用語が今すぐ統合されます — この操作は元に戻せません。",
    "Merging…": "統合中…",
    "Execute merge": "統合を実行",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "親",
    Version: "バージョン",
    Rename: "名前を変更",
    "Delete term": "用語を削除",
    "Delete taxonomy": "タクソノミーを削除",
    "Move to trash?": "ゴミ箱に移動しますか？",
    "Move to trash": "ゴミ箱に移動",
    'Move "{name}" to trash?': "「{name}」をゴミ箱に移動しますか？",
    'Move "{name}" and its terms to trash?': "「{name}」とその用語をゴミ箱に移動しますか？",
    "No terms yet.": "用語はまだありません。",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "名前は必須です。",
    "Failed to create taxonomy": "タクソノミーの作成に失敗しました",
    "Failed to create term": "用語の作成に失敗しました",
    "Renamed.": "名前を変更しました。",
    "Failed to rename term": "用語の名前変更に失敗しました",
    "failed to load taxonomies": "タクソノミーの読み込みに失敗しました",
    "Failed to delete term": "用語の削除に失敗しました",
    "Failed to delete taxonomy": "タクソノミーの削除に失敗しました",
    "Failed to plan the merge": "統合の計画に失敗しました",
    "Failed to confirm the merge": "統合の確定に失敗しました",
    "Failed to execute the merge": "統合の実行に失敗しました",
    "Actions for taxonomy \"{name}\"": "タクソノミー\"{name}\"の操作",
    "Actions for term \"{name}\"": "用語\"{name}\"の操作",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "もっと見る", "Show less": "表示を減らす", "Search terms": "用語を検索" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "名前を入力して Enter キーを押してください" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "当てはまるカテゴリーとタグにチェックを入れて保存してください。", "Save categories & tags": "カテゴリーとタグを保存", "Categories & tags saved.": "カテゴリーとタグを保存しました。", "Failed to save categories & tags": "カテゴリーとタグを保存できませんでした", "Loading categories & tags…": "カテゴリーとタグを読み込み中…", "Failed to load categories & tags": "カテゴリーとタグを読み込めませんでした" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
