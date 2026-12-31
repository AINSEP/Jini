
export const MEDIA_ADDONS_I18N = {
    Close: "閉じる", "Previous asset": "前のアセット", "Next asset": "次のアセット", Media: "メディア", "Loading media…": "メディアを読み込んでいます…", "Remote image URL": "リモート画像の URL", "Import from URL": "URL からインポート", "Importing…": "インポート中…", "Imported image alt text (optional)": "インポート画像の代替テキスト（任意）", "Could not import media.": "メディアをインポートできませんでした。",
    "Created by": "作成者", Unknown: "不明", Provider: "プロバイダー", Model: "モデル", "Upload image": "画像をアップロード", Import: "インポート", "Enter an https:// image URL.": "https:// で始まる画像 URL を入力してください。",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "今ゴミ箱に移動した項目は {days} 日後に完全に削除されます。以前に移動した項目には、その行に表示された日付が適用されます。", "Kept until deleted": "削除するまで保持", "{days} days left": "残り {days} 日", "Trash is empty.": "ゴミ箱は空です。", "Media you trash appears here.": "ゴミ箱に移動したメディアはここに表示されます。", Restore: "復元", "failed to restore": "復元できませんでした", "Long image": "縦長の画像",
    "That media item wasn't found.": "そのメディアは見つかりませんでした。", "Extra large": "特大", "Size": "サイズ", "Small": "小", "Medium": "中", "Large": "大", "Upload video": "動画をアップロード", "Upload image or video": "画像または動画をアップロード",
    "Video captions": "動画の字幕", "WebVTT file": "WebVTT ファイル", "No captions": "字幕なし", "Could not load caption files.": "字幕ファイルを読み込めませんでした。", "Caption language": "字幕の言語", "Caption label": "字幕のラベル", "This file is too large to upload here. The limit is {limit} MiB.": "このファイルは大きすぎるため、ここではアップロードできません。上限は {limit} MiB です。", "more media could not be loaded": "さらにメディアを読み込めませんでした",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "完全に削除しますか？",
    "Delete permanently": "完全に削除",
    "Permanently delete": "完全に削除",
    "This cannot be undone.": "この操作は元に戻せません。",
    "Close editing": "編集を閉じる",
    "Edit metadata": "メタデータを編集",
    Trash: "ゴミ箱",
    Edit: "編集",
    Replace: "置換",
    Remove: "削除",
    "Media unavailable": "メディアを利用できません",
    "Broken media reference": "メディア参照が壊れています",
    "Edit this instance": "このインスタンスを編集",
    "Actions for \"{title}\"": "\"{title}\"の操作",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "編集中",
    Title: "タイトル",
    Alt: "代替テキスト",
    Slug: "スラッグ",
    Caption: "キャプション",
    Credit: "クレジット",
    "Width (px)": "幅（px）",
    "Height (px)": "高さ（px）",
    "CSS class (optional)": "CSSクラス（任意）",
    "File URL": "ファイルURL",
    "Embed code": "埋め込みコード",
    sha256: "sha256",
    Copied: "コピーしました",
    Copy: "コピー",
    "Saving…": "保存中…",
    Save: "保存",
    Cancel: "キャンセル",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "{title} を選択",
    "{count} selected": "{count} 件選択中",
    "Move to Trash": "ゴミ箱に移動",
    "failed to load media": "メディアを読み込めませんでした",
    "upload failed": "アップロードに失敗しました",
    "delete failed": "削除に失敗しました",
    "failed to save media metadata": "メディアのメタデータを保存できませんでした",
    "Drop the file to upload": "ファイルをドロップしてアップロード",
    "This file type can't be uploaded here.": "この種類のファイルはここではアップロードできません。",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML属性（任意）",
    "Event handler attributes like '{attribute}' are not allowed.": "'{attribute}' のようなイベントハンドラ属性は許可されていません。",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' に javascript: の値は使用できません。",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' に安全でないスタイルの値は使用できません。",
    "Could not parse HTML attributes near '{fragment}'.": "'{fragment}' 付近のHTML属性を解析できませんでした。",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' は許可されたHTML属性ではありません。",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "コンテンツ",
    "Upload and manage image and video assets used across the site.":
      "サイト全体で使用される画像・動画アセットをアップロードして管理します。",
    All: "すべて",
    Images: "画像",
    Videos: "動画",
    "External Providers": "外部プロバイダー",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "画像はまだありません。",
    "No videos yet.": "動画はまだありません。",
    "Uploaded images appear here once you add them.": "アップロードした画像はここに表示されます。",
    "Uploaded videos appear here once you add them.": "アップロードした動画はここに表示されます。",
    "Some items have no detected type and aren't shown in this tab.": "一部の項目は種類を判定できないため、このタブには表示されません。",
    "You can find them on the All tab.": "「すべて」タブで確認できます。",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "並べ替え",
    "Created (newest first)": "作成日（新しい順）",
    "Alphabetical (A–Z)": "アルファベット順（A–Z）",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "「{title}」を編集",
    "View \"{title}\" larger": "「{title}」を拡大表示",
    "native": "元のサイズ",
    "failed to read file": "ファイルを読み込めませんでした",
    "File to upload": "アップロードするファイル",
    "Choose file": "ファイルを選択",
    "No file chosen": "ファイルが選択されていません",
    "Alt text (optional)": "代替テキスト（任意）",
    "Uploading…": "アップロード中…",
    Upload: "アップロード",
    "No media uploaded yet.": "メディアはまだアップロードされていません。",
    "Use Upload image above to add your first file.": "上の「画像をアップロード」から最初のファイルを追加できます。",
    "Preview not available": "プレビューは利用できません",
    "Untitled asset": "無題のアセット",
    "Download original": "オリジナルをダウンロード",
  };

export const copy = {
  ...MEDIA_LIBRARY_I18N,
  ...MEDIA_TOOLBAR_BASE_I18N,
  ...MEDIA_EDIT_PANEL_I18N,
  ...MEDIA_HTML_ATTRIBUTES_I18N,
  ...MEDIA_DIALOGS_BASE_I18N,
  ...MEDIA_HOOKS_I18N,
  ...MEDIA_ADDONS_I18N,
};
