
export const MENUS_LIST_I18N = {
    "Loading menus…": "正在加载菜单…",
    "Build navigation menus for your theme's header and footer.": "为主题的页眉和页脚创建导航菜单。",
    Content: "内容",
    Menus: "菜单",
    "Add New": "新建",
    "No menus yet.": "暂无菜单。",
    "Create your first menu to get started.": "创建您的第一个菜单以开始使用。",
    Actions: "操作",
    "Move to trash?": "移到回收站？",
    "Move to trash": "移到回收站",
    'Move "{title}" to trash?': "将\"{title}\"移到回收站？",
    "This item changed since you loaded it. Reload and try again.": "此项目自加载后已更改,请刷新后重试。",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "正在加载菜单…",
    "Menu slug": "菜单路径标识",
    Back: "返回",
    "New menu": "新建菜单",
    "Edit menu": "编辑菜单",
    "Build this menu's items and where each one links to.": "创建此菜单的项目并设置各自的链接。",
    "Menu title": "菜单标题",
    URL: "URL",
    Route: "路由",
    Entry: "条目",
    Term: "术语",
    "+ child": "+ 子项",
    "+ Add item": "+ 添加项目",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "您编辑期间此菜单已被更改。您的修改仍在这里，请在重新加载前复制。",
    "This menu is no longer available. Copy your edits before leaving.": "此菜单已不可用。离开前请复制您的修改。",
    "failed to load menu": "菜单加载失败",
    "Remove \"{label}\"? This will also remove {count} nested item.": "移除“{label}”？同时会移除 {count} 个子项。",
    "Remove \"{label}\"? This will also remove {count} nested items.": "移除“{label}”？同时会移除 {count} 个子项。",
    "this item": "此项",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "路由名称",
    "route name": "路由名称",
    "Entry ID": "条目 ID",
    "entry id": "条目 ID",
    "Term ID": "术语 ID",
    "term id": "术语 ID",
    "Taxonomy": "分类法",
    "taxonomy": "分类法",
    "Item label": "项目标签",
    "Link type": "链接类型",
    "Move up": "上移",
    "Move item up": "上移项目",
    "Move down": "下移",
    "Move item down": "下移项目",
    "Add child item": "添加子项目",
    "Remove item": "移除项目",
    "Choose a parent": "选择父级项目",
    "Move to parent": "移到父级下",
    "Move to top level": "移到顶层",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "复制 HTML 嵌入代码",
    Options: "选项",
    HTML: "HTML",
    "Menu HTML": "菜单 HTML",
    "Menu editor mode": "菜单编辑模式",
    "Copied!": "已复制！",
    "Could not copy embed": "无法复制嵌入代码",
    Advanced: "高级",
    "CSS class": "CSS 类",
    Icon: "图标",
    Description: "描述",
    "Link rel": "链接 rel 属性",
    "Open in new tab": "在新标签页中打开",
  };

export const PAGE_LINK_COPY = ["页面","选择页面…","页面未发布"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
