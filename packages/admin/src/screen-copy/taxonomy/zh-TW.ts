
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "尚無分類系統",
    "Copy HTML embed": "複製 HTML 嵌入碼",
    "Copied!": "已複製！",
    "Could not copy embed": "無法複製嵌入碼",
    Content: "內容",
    "Categories & Tags": "分類與標籤",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "使用分類法與詞彙組織內容 — 分類、標籤,以及您定義的任何自訂階層結構。",
    "New taxonomy": "新增分類法",
    "+ Add term": "+ 新增詞彙",
    "New term in {name}": "在 {name} 中新增詞彙",
    "Term name": "詞彙名稱",
    "(top level)": "(頂層)",
    "Add term": "新增詞彙",
    Hierarchical: "階層式",
    "Create taxonomy": "建立分類法",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "合併到另一個詞彙",
    "Choose a term…": "選擇詞彙…",
    "Planning…": "規劃中…",
    "Plan merge": "規劃合併",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "這將把 {count} 個重疊的內容指派移動到目標詞彙,並將其與",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "合併。確認操作會核發一次性執行權杖 — 目前尚未合併任何內容。",
    "Confirming…": "確認中…",
    "Confirm merge": "確認合併",
    "Confirmed. Executing merges the terms now — this cannot be undone.": "已確認。執行操作將立即合併這些詞彙 — 此操作無法復原。",
    "Merging…": "合併中…",
    "Execute merge": "執行合併",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "上層",
    Version: "版本",
    Rename: "重新命名",
    "Delete term": "刪除詞彙",
    "Delete taxonomy": "刪除分類法",
    "Move to trash?": "移到資源回收筒？",
    "Move to trash": "移到資源回收筒",
    'Move "{name}" to trash?': "將「{name}」移到資源回收筒？",
    'Move "{name}" and its terms to trash?': "將「{name}」及其詞彙移到資源回收筒？",
    "No terms yet.": "尚無詞彙。",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "名稱為必填欄位。",
    "Failed to create taxonomy": "建立分類法失敗",
    "Failed to create term": "建立詞彙失敗",
    "Renamed.": "已重新命名。",
    "Failed to rename term": "重新命名詞彙失敗",
    "failed to load taxonomies": "分類法載入失敗",
    "Failed to delete term": "刪除詞彙失敗",
    "Failed to delete taxonomy": "刪除分類法失敗",
    "Failed to plan the merge": "規劃合併失敗",
    "Failed to confirm the merge": "確認合併失敗",
    "Failed to execute the merge": "執行合併失敗",
    "Actions for taxonomy \"{name}\"": "分類法\"{name}\"的操作",
    "Actions for term \"{name}\"": "詞彙\"{name}\"的操作",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "查看更多", "Show less": "收合", "Search terms": "搜尋詞彙" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "輸入名稱，然後按 Enter 鍵" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "勾選適用的分類和標籤，然後儲存。", "Save categories & tags": "儲存分類與標籤", "Categories & tags saved.": "分類與標籤已儲存。", "Failed to save categories & tags": "無法儲存分類與標籤", "Loading categories & tags…": "正在載入分類與標籤…", "Failed to load categories & tags": "無法載入分類與標籤" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
