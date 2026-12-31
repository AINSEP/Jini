
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "暂无分类体系",
    "Copy HTML embed": "复制 HTML 嵌入代码",
    "Copied!": "已复制！",
    "Could not copy embed": "无法复制嵌入代码",
    Content: "内容",
    "Categories & Tags": "分类与标签",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "使用分类法和术语组织内容 — 分类、标签,以及您定义的任何自定义层级结构。",
    "New taxonomy": "新建分类法",
    "+ Add term": "+ 添加术语",
    "New term in {name}": "在 {name} 中新建术语",
    "Term name": "术语名称",
    "(top level)": "(顶级)",
    "Add term": "添加术语",
    Hierarchical: "分层",
    "Create taxonomy": "创建分类法",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "合并到另一个术语",
    "Choose a term…": "选择术语…",
    "Planning…": "规划中…",
    "Plan merge": "规划合并",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "这将把 {count} 个重叠的内容分配移动到目标术语,并将其与",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "合并。确认操作会颁发一次性执行令牌 — 目前尚未合并任何内容。",
    "Confirming…": "确认中…",
    "Confirm merge": "确认合并",
    "Confirmed. Executing merges the terms now — this cannot be undone.": "已确认。执行操作将立即合并这些术语 — 此操作无法撤销。",
    "Merging…": "合并中…",
    "Execute merge": "执行合并",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "上级",
    Version: "版本",
    Rename: "重命名",
    "Delete term": "删除术语",
    "Delete taxonomy": "删除分类法",
    "Move to trash?": "移到回收站？",
    "Move to trash": "移到回收站",
    'Move "{name}" to trash?': "将\"{name}\"移到回收站？",
    'Move "{name}" and its terms to trash?': "将\"{name}\"及其术语移到回收站？",
    "No terms yet.": "暂无术语。",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "名称为必填项。",
    "Failed to create taxonomy": "创建分类法失败",
    "Failed to create term": "创建术语失败",
    "Renamed.": "已重命名。",
    "Failed to rename term": "重命名术语失败",
    "failed to load taxonomies": "分类法加载失败",
    "Failed to delete term": "删除术语失败",
    "Failed to delete taxonomy": "删除分类法失败",
    "Failed to plan the merge": "规划合并失败",
    "Failed to confirm the merge": "确认合并失败",
    "Failed to execute the merge": "执行合并失败",
    "Actions for taxonomy \"{name}\"": "分类法\"{name}\"的操作",
    "Actions for term \"{name}\"": "术语\"{name}\"的操作",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "查看更多", "Show less": "收起", "Search terms": "搜索术语" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "输入名称，然后按回车键" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "勾选适用的分类和标签，然后保存。", "Save categories & tags": "保存分类与标签", "Categories & tags saved.": "分类与标签已保存。", "Failed to save categories & tags": "无法保存分类与标签", "Loading categories & tags…": "正在加载分类与标签…", "Failed to load categories & tags": "无法加载分类与标签" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
