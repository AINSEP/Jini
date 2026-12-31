
export const COLLECTIONS_LIST_I18N = {
    Content: "内容",
    Collections: "集合",
    "Content types you define, each with its own set of entries.":
      "您定义的内容类型,每种都有各自的一组条目。",
    "New content type": "新建内容类型",
    Key: "键",
    Fields: "字段",
    "Queryable fields": "可查询字段",
    Entries: "条目",
    "Manage entries": "管理条目",
    "No Collections yet.": "暂无集合。",
    "Create your first content type to start adding entries.": "创建您的第一个内容类型以开始添加条目。",
    Deprecate: "标记为已弃用",
    Delete: "永久删除",
    Reactivate: "重新启用",
    "Deprecate content type": "弃用内容类型",
    "Delete content type": "永久删除内容类型",
    "Actions for content type \"{label}\"": "内容类型\"{label}\"的操作",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "字段",
    Required: "必填",
    "Use for filtering and sorting": "用于筛选和排序",
    "Remove field": "删除字段",
    "Add field": "添加字段",
    "Create content type": "创建内容类型",
    "Edit fields —": "编辑字段 —",
    "Save fields": "保存字段",
    "Edit fields": "编辑字段",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "此集合中所有“{label}”条目。",
    "New entry": "新建条目",
    "No entries yet in {label}.": "“{label}”中暂无条目。",
    "Edit {label} entry": "编辑{label}条目",
    "New {label} entry": "新建{label}条目",
    "Update this entry's title, fields, and body.": "更新此条目的标题、字段和正文。",
    "Entry title": "条目标题",
    Publish: "发布",
    Unpublish: "取消发布",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "条目加载失败",
    "failed to load content types": "内容类型加载失败",
    "failed to load entry": "条目加载失败",
    "save failed": "保存失败",
    "Fix the invalid JSON before saving.": "请在保存前修复无效的 JSON。",
    "Failed to create content type": "创建内容类型失败",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "键必须以小写字母开头，且只能包含小写字母、数字和下划线（最多 64 个字符）。",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "字段名称必须以小写字母开头，且只能包含小写字母、数字和下划线。",
    "Label is required.": "必须填写标签。",
    "At least one field is required.": "至少需要一个字段。",
    "Failed to update fields": "更新字段失败",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "嵌入", "Copy embed code": "复制嵌入代码", Copied: "已复制" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "正在加载条目…", 'Unknown content type "{contentTypeKey}".': '未知内容类型“{contentTypeKey}”。', "Entry slug": "条目 slug", "Loading entry…": "正在加载条目…", "Entry not found.": "未找到条目。", Formatting: "格式", "Choose only the fields you need to filter or sort by.": "只选择需要用于筛选或排序的字段。", "e.g. {example}": "例如：{example}", "e.g. Recipe": "例如：食谱", "Remove this field from the new content type": "从新内容类型中删除此字段", "Remove this field from this content type": "从此内容类型中删除此字段", "Loading content types…": "正在加载内容类型…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
