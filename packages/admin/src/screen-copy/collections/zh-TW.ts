
export const COLLECTIONS_LIST_I18N = {
    Content: "內容",
    Collections: "集合",
    "Content types you define, each with its own set of entries.":
      "您定義的內容類型,每種都有各自的一組項目。",
    "New content type": "新增內容類型",
    Key: "鍵",
    Fields: "欄位",
    "Queryable fields": "可查詢欄位",
    Entries: "項目",
    "Manage entries": "管理項目",
    "No Collections yet.": "尚無集合。",
    "Create your first content type to start adding entries.": "建立您的第一個內容類型以開始新增項目。",
    Deprecate: "標記為已淘汰",
    Delete: "永久刪除",
    Reactivate: "重新啟用",
    "Deprecate content type": "淘汰內容類型",
    "Delete content type": "永久刪除內容類型",
    "Actions for content type \"{label}\"": "內容類型\"{label}\"的操作",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "欄位",
    Required: "必填",
    "Use for filtering and sorting": "用於篩選和排序",
    "Remove field": "移除欄位",
    "Add field": "新增欄位",
    "Create content type": "建立內容類型",
    "Edit fields —": "編輯欄位 —",
    "Save fields": "儲存欄位",
    "Edit fields": "編輯欄位",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "此集合中所有「{label}」項目。",
    "New entry": "新增項目",
    "No entries yet in {label}.": "「{label}」中尚無項目。",
    "Edit {label} entry": "編輯{label}項目",
    "New {label} entry": "新增{label}項目",
    "Update this entry's title, fields, and body.": "更新此項目的標題、欄位和內容。",
    "Entry title": "項目標題",
    Publish: "發布",
    Unpublish: "取消發布",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "項目載入失敗",
    "failed to load content types": "內容類型載入失敗",
    "failed to load entry": "項目載入失敗",
    "save failed": "儲存失敗",
    "Fix the invalid JSON before saving.": "請在儲存前修正無效的 JSON。",
    "Failed to create content type": "建立內容類型失敗",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "鍵必須以小寫字母開頭，且只能包含小寫字母、數字和底線（最多 64 個字元）。",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "欄位名稱必須以小寫字母開頭，且只能包含小寫字母、數字和底線。",
    "Label is required.": "必須填寫標籤。",
    "At least one field is required.": "至少需要一個欄位。",
    "Failed to update fields": "更新欄位失敗",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "嵌入", "Copy embed code": "複製嵌入代碼", Copied: "已複製" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "正在載入項目…", 'Unknown content type "{contentTypeKey}".': '未知的內容類型「{contentTypeKey}」。', "Entry slug": "項目 slug", "Loading entry…": "正在載入項目…", "Entry not found.": "找不到項目。", Formatting: "格式設定", "Choose only the fields you need to filter or sort by.": "只選取需要用於篩選或排序的欄位。", "e.g. {example}": "例如：{example}", "e.g. Recipe": "例如：食譜", "Remove this field from the new content type": "從新內容類型移除此欄位", "Remove this field from this content type": "從此內容類型移除此欄位", "Loading content types…": "正在載入內容類型…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
