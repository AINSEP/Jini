
export const MENUS_LIST_I18N = {
    "Loading menus…": "正在載入選單…",
    "Build navigation menus for your theme's header and footer.": "為主題的頁首和頁尾建立導覽選單。",
    Content: "內容",
    Menus: "選單",
    "Add New": "新增",
    "No menus yet.": "尚無選單。",
    "Create your first menu to get started.": "建立您的第一個選單以開始使用。",
    Actions: "操作",
    "Move to trash?": "移到資源回收筒？",
    "Move to trash": "移到資源回收筒",
    'Move "{title}" to trash?': "將「{title}」移到資源回收筒？",
    "This item changed since you loaded it. Reload and try again.": "此項目自載入後已變更,請重新整理後再試一次。",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "正在載入選單…",
    "Menu slug": "選單路徑識別碼",
    Back: "返回",
    "New menu": "新增選單",
    "Edit menu": "編輯選單",
    "Build this menu's items and where each one links to.": "建立此選單的項目,並設定各自的連結。",
    "Menu title": "選單標題",
    URL: "URL",
    Route: "路由",
    Entry: "項目",
    Term: "詞彙",
    "+ child": "+ 子項目",
    "+ Add item": "+ 新增項目",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "您編輯期間此選單已被變更。您的修改仍在這裡，請在重新載入前複製。",
    "This menu is no longer available. Copy your edits before leaving.": "此選單已無法使用。離開前請複製您的修改。",
    "failed to load menu": "選單載入失敗",
    "Remove \"{label}\"? This will also remove {count} nested item.": "要移除「{label}」嗎？同時會移除 {count} 個子項目。",
    "Remove \"{label}\"? This will also remove {count} nested items.": "要移除「{label}」嗎？同時會移除 {count} 個子項目。",
    "this item": "此項目",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "路由名稱",
    "route name": "路由名稱",
    "Entry ID": "項目 ID",
    "entry id": "項目 ID",
    "Term ID": "詞彙 ID",
    "term id": "詞彙 ID",
    "Taxonomy": "分類法",
    "taxonomy": "分類法",
    "Item label": "項目標籤",
    "Link type": "連結類型",
    "Move up": "上移",
    "Move item up": "上移項目",
    "Move down": "下移",
    "Move item down": "下移項目",
    "Add child item": "新增子項目",
    "Remove item": "移除項目",
    "Choose a parent": "選擇父層項目",
    "Move to parent": "移到父層下",
    "Move to top level": "移到最上層",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "複製 HTML 嵌入碼",
    Options: "選項",
    HTML: "HTML",
    "Menu HTML": "選單 HTML",
    "Menu editor mode": "選單編輯模式",
    "Copied!": "已複製！",
    "Could not copy embed": "無法複製嵌入碼",
    Advanced: "進階",
    "CSS class": "CSS 類別",
    Icon: "圖示",
    Description: "說明",
    "Link rel": "連結 rel 屬性",
    "Open in new tab": "在新分頁中開啟",
  };

export const PAGE_LINK_COPY = ["頁面","選擇頁面…","頁面未發佈"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
