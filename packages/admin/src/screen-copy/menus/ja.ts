
export const MENUS_LIST_I18N = {
    "Loading menus…": "メニューを読み込み中…",
    "Build navigation menus for your theme's header and footer.": "テーマのヘッダーとフッター用のナビゲーションメニューを作成します。",
    Content: "コンテンツ",
    Menus: "メニュー",
    "Add New": "新規追加",
    "No menus yet.": "メニューはまだありません。",
    "Create your first menu to get started.": "最初のメニューを作成して始めましょう。",
    Actions: "操作",
    "Move to trash?": "ゴミ箱に移動しますか？",
    "Move to trash": "ゴミ箱に移動",
    'Move "{title}" to trash?': "「{title}」をゴミ箱に移動しますか？",
    "This item changed since you loaded it. Reload and try again.": "この項目は読み込み後に変更されています。更新してもう一度お試しください。",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "メニューを読み込み中…",
    "Menu slug": "メニューのスラッグ",
    Back: "戻る",
    "New menu": "新規メニュー",
    "Edit menu": "メニューを編集",
    "Build this menu's items and where each one links to.": "このメニューの項目と、それぞれのリンク先を設定します。",
    "Menu title": "メニューのタイトル",
    URL: "URL",
    Route: "ルート",
    Entry: "エントリ",
    Term: "用語",
    "+ child": "+ 子項目",
    "+ Add item": "+ 項目を追加",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "編集中にこのメニューが変更されました。編集内容はここに残っています。再読み込みする前にコピーしてください。",
    "This menu is no longer available. Copy your edits before leaving.": "このメニューは利用できなくなりました。離れる前に編集内容をコピーしてください。",
    "failed to load menu": "メニューを読み込めませんでした",
    "Remove \"{label}\"? This will also remove {count} nested item.": "「{label}」を削除しますか？下位の項目 {count} 件も削除されます。",
    "Remove \"{label}\"? This will also remove {count} nested items.": "「{label}」を削除しますか？下位の項目 {count} 件も削除されます。",
    "this item": "この項目",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "ルート名",
    "route name": "ルート名",
    "Entry ID": "エントリ ID",
    "entry id": "エントリ ID",
    "Term ID": "用語 ID",
    "term id": "用語 ID",
    "Taxonomy": "タクソノミー",
    "taxonomy": "タクソノミー",
    "Item label": "項目のラベル",
    "Link type": "リンクの種類",
    "Move up": "上へ移動",
    "Move item up": "項目を上へ移動",
    "Move down": "下へ移動",
    "Move item down": "項目を下へ移動",
    "Add child item": "子項目を追加",
    "Remove item": "項目を削除",
    "Choose a parent": "親項目を選択",
    "Move to parent": "親の下へ移動",
    "Move to top level": "最上位へ移動",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML埋め込みコードをコピー",
    Options: "オプション",
    HTML: "HTML",
    "Menu HTML": "メニューの HTML",
    "Menu editor mode": "メニューエディターのモード",
    "Copied!": "コピーしました！",
    "Could not copy embed": "埋め込みコードをコピーできませんでした",
    Advanced: "詳細設定",
    "CSS class": "CSS クラス",
    Icon: "アイコン",
    Description: "説明",
    "Link rel": "リンクの rel 属性",
    "Open in new tab": "新しいタブで開く",
  };

export const PAGE_LINK_COPY = ["ページ","ページを選択…","ページは未公開です"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
