import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "属性", "e.g. Enter your work email": "例: 仕事用メールアドレスを入力", "Existing fields cannot be removed once created": "既存のフィールドは作成後に削除できません", "Loading submission…": "送信内容を読み込み中…", "Loading submissions…": "送信内容を読み込み中…", "Form sections": "フォームのセクション", "Loading form…": "フォームを読み込み中…", "Loading forms…": "フォームを読み込み中…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "不明なフィールド",

    "Created / Updated": "作成 / 更新",
    "Created {created} · Updated {updated}": "作成 {created} · 更新 {updated}",
    "Created {date}": "作成 {date}",
    "Updated {date}": "更新 {date}",
    "Builder": "ビルダー",
    "HTML": "HTML",
    "Form authoring mode": "フォームの編集モード",
    "Form HTML": "フォームのHTML",
    "Copy HTML embed": "HTML埋め込みコードをコピー",
    "Copied!": "コピーしました！",
    "Could not copy embed": "埋め込みコードをコピーできませんでした",
    "Send": "送信",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "このフォームは開いた後に変更されました。最新版を表示するには再読み込みしてください。",
    "Reload form": "フォームを再読み込み",
    "Reloading discards your unsaved changes.": "再読み込みすると、保存されていない変更は破棄されます。",
    "Create form": "フォームを作成",
    Form: "フォーム",
    "Configure a new form's fields.": "新規フォームのフィールドを設定します。",
    "Configure this form's fields, or review its submissions.": "このフォームのフィールドを設定するか、送信内容を確認します。",
    Submissions: "送信内容",
    "Back to forms": "フォームに戻る",
    "Actions for form \"{name}\"": "フォーム\"{name}\"の操作",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "ゴミ箱に移動しますか？",
    "Move to trash": "ゴミ箱に移動",
    Move: "次の項目",
    "to trash? It will disappear from the site and from this list.": "をゴミ箱に移動しますか？サイトとこの一覧から削除されます。",
    "Field attributes —": "フィールド属性 —",
    "CSS classes": "CSS クラス",
    "HTML attributes": "HTML 属性",
    Value: "値",
    Remove: "削除",
    "Add attribute": "属性を追加",
    ID: "ID",
    Type: "種類",
    Req: "必須",
    "Max length": "最大長",
    "Add field": "フィールドを追加",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "短いテキスト", "段落", "メール", "電話", "ウェブサイトのアドレス", "数値", "スライダー", "日付", "時刻", "日付と時刻",
    "ドロップダウン", "複数選択リスト", "ラジオボタン", "チェックボックス", "チェックボックス（複数）", "トグルスイッチ", "ファイルのアップロード", "非表示の値",
    "テキスト", "選択肢", "数値と日付", "その他",
    "フィールドの設定 —", "フィールド「{name}」の設定", "CSS クラスと HTML 属性", "必須", "設定", "プレースホルダー",
    "ヘルプテキスト", "フィールドの下に表示され、スクリーンリーダーで読み上げられます。", "選択肢",
    "ラベルは訪問者に表示されます。値は送信内容に保存され、編集するまでラベルに連動します。",
    "選択肢 {n} のラベル", "選択肢 {n} の値", "選択肢 {n} を既定で選択", "選択肢 {n} を上へ移動", "選択肢 {n} を下へ移動", "選択肢 {n} を削除", "選択肢を追加",
    "既定値", "既定でオン", "なし", "長さ", "最小文字数", "最小", "最大", "パターン",
    "任意。回答全体が一致する必要があります（例: 数字のみなら [0-9]+）。グループ、| 、複数回の繰り返しは使えません。",
    "範囲", "刻み", "ファイル", "すべて未選択にすると、安全な形式（画像、動画、PDF）をすべて受け付けます。", "画像", "動画", "PDF", "最大サイズ（MB）",
    "長さは整数で入力してください。", "最小値は最大値以下にしてください。", "そのパターンは使えません。", "最小・最大・刻みには数値を入力してください。",
    "刻みは 0 より大きくしてください。", "選択肢を 1 つ以上追加してください。", "各選択肢にはラベルと一意の値が必要です。", "既定値は数値にしてください。", "最大サイズは 10 MB です。",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["保存されていない変更を破棄しますか？", "このフォームの変更は保存されていません。", "変更を破棄", "編集を続ける",
    "クラスに制限はありません（例: Tailwind md:col-span-2）。属性名は aria-*、data-*、または安全なレイアウト属性である必要があります。onclick などのイベントハンドラーは拒否されます。"];

export const FORMS_LIST_I18N = {
    Back: "戻る",
    Content: "コンテンツ",
    Forms: "フォーム",
    "Manage the forms embedded across the site and their submissions.":
      "サイト全体に埋め込まれたフォームとその送信内容を管理します。",
    "New form": "新規フォーム",
    "No forms yet.": "フォームはまだありません。",
    "Create your first form to start collecting submissions.": "最初のフォームを作成して、送信内容の収集を始めましょう。",
    Slug: "スラッグ",
    Fields: "フィールド",
    Notify: "通知",
    off: "オフ",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "回答の送信先",
    "フォームプロバイダーを読み込み中…",
    "回答はこのサイトの受信箱に保存されます。",
    "回答はフォームの項目に照らして確認されます。",
    "迷惑送信の対策は有効です。",
    "ボットと繰り返し送信はブロックされます。初期設定では、訪問者は 1 つのフォームを 1 分間に 5 回まで、開いてから 1 秒以上経過した後に送信できます。",
    "書き出したページは保護が弱くなる場合があります。埋め込みコードを自分で書く場合は、コピーした HTML の非表示項目を残してください。",
    "これを変更しても、項目とこれまでの回答は保持されます。変更後は、このフォームを表示するすべてのページを公開し直してください。",
    "フォームプロバイダーがオフになっているか失敗しているため、このフォームは回答を受け付けられません。「プラグイン」でプラグインを有効にするか、別のプロバイダーを選んでください。保存した選択は保持され、その他の変更は引き続き保存されます。",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "送信内容に戻る",
    "Submitted at": "送信日時",
    "Schema hash": "スキーマハッシュ",
    "Technical details": "技術的な詳細",
    "Source IP": "送信元 IP",
    "Delete submission": "送信内容を削除",
    "Confirm delete": "削除の確認",
    "Delete permanently?": "完全に削除しますか？",
    "This cannot be undone.": "この操作は元に戻せません。",
    "It will disappear from this list. You can restore it from the Trash.": "この一覧から削除されます。ゴミ箱から復元できます。",
    View: "表示",
    "Load more": "さらに読み込む",
    "Loading…": "読み込み中…",
    "No submissions yet.": "送信内容はまだありません。",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "ja": FIELD_SETTINGS_TRANSLATIONS } })["ja"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "ja": FORMS_LEAVE_GUARD_TRANSLATIONS } })["ja"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "ja": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["ja"],
};
