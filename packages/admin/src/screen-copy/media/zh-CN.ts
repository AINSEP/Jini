
export const MEDIA_ADDONS_I18N = {
    Close: "关闭", "Previous asset": "上一个资源", "Next asset": "下一个资源", Media: "媒体", "Loading media…": "正在加载媒体…", "Remote image URL": "远程图片 URL", "Import from URL": "从 URL 导入", "Importing…": "正在导入…", "Imported image alt text (optional)": "导入图片的替代文本（可选）", "Could not import media.": "无法导入媒体。",
    "Created by": "创建者", Unknown: "未知", Provider: "提供商", Model: "模型", "Upload image": "上传图片", Import: "导入", "Enter an https:// image URL.": "请输入 https:// 图片 URL。",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "现在移到回收站的项目将在 {days} 天后永久删除。之前移入的项目保留其所在行显示的日期。", "Kept until deleted": "保留至手动删除", "{days} days left": "剩余 {days} 天", "Trash is empty.": "回收站为空。", "Media you trash appears here.": "移到回收站的媒体会显示在这里。", Restore: "恢复", "failed to restore": "恢复失败", "Long image": "长图",
    "That media item wasn't found.": "未找到该媒体项。", "Extra large": "特大", "Size": "大小", "Small": "小", "Medium": "中", "Large": "大", "Upload video": "上传视频", "Upload image or video": "上传图片或视频",
    "Video captions": "视频字幕", "WebVTT file": "WebVTT 文件", "No captions": "无字幕", "Could not load caption files.": "无法加载字幕文件。", "Caption language": "字幕语言", "Caption label": "字幕标签", "This file is too large to upload here. The limit is {limit} MiB.": "此文件过大，无法在此上传。上限为 {limit} MiB。", "more media could not be loaded": "无法加载更多媒体",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "永久删除？",
    "Delete permanently": "永久删除",
    "Permanently delete": "永久删除",
    "This cannot be undone.": "此操作无法撤销。",
    "Close editing": "关闭编辑",
    "Edit metadata": "编辑元数据",
    Trash: "回收站",
    Edit: "编辑",
    Replace: "替换",
    Remove: "移除",
    "Media unavailable": "媒体不可用",
    "Broken media reference": "媒体引用已损坏",
    "Edit this instance": "编辑此实例",
    "Actions for \"{title}\"": "\"{title}\"的操作",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "编辑中",
    Title: "标题",
    Alt: "替代文本",
    Slug: "别名",
    Caption: "说明文字",
    Credit: "版权信息",
    "Width (px)": "宽度（px）",
    "Height (px)": "高度（px）",
    "CSS class (optional)": "CSS 类（可选）",
    "File URL": "文件网址",
    "Embed code": "嵌入代码",
    sha256: "sha256",
    Copied: "已复制",
    Copy: "复制",
    "Saving…": "保存中…",
    Save: "保存",
    Cancel: "取消",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "选择{title}",
    "{count} selected": "已选择 {count} 项",
    "Move to Trash": "移至回收站",
    "failed to load media": "媒体加载失败",
    "upload failed": "上传失败",
    "delete failed": "删除失败",
    "failed to save media metadata": "媒体元数据保存失败",
    "Drop the file to upload": "拖放文件即可上传",
    "This file type can't be uploaded here.": "此类型的文件无法在此处上传。",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML 属性（可选）",
    "Event handler attributes like '{attribute}' are not allowed.": "不允许使用事件处理程序属性，如“{attribute}”。",
    "'{attribute}' cannot use a javascript: value.": "“{attribute}”不能使用 javascript: 值。",
    "'{attribute}' cannot use an unsafe style value.": "“{attribute}”不能使用不安全的样式值。",
    "Could not parse HTML attributes near '{fragment}'.": "无法解析“{fragment}”附近的 HTML 属性。",
    "'{attribute}' is not an allowed HTML attribute.": "“{attribute}”不是允许的 HTML 属性。",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "内容",
    "Upload and manage image and video assets used across the site.":
      "上传并管理整个网站使用的图片和视频资源。",
    All: "全部",
    Images: "图片",
    Videos: "视频",
    "External Providers": "外部服务商",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "还没有图片。",
    "No videos yet.": "还没有视频。",
    "Uploaded images appear here once you add them.": "上传的图片将显示在这里。",
    "Uploaded videos appear here once you add them.": "上传的视频将显示在这里。",
    "Some items have no detected type and aren't shown in this tab.": "部分项目未检测到类型，未在此标签页中显示。",
    "You can find them on the All tab.": "您可以在“全部”标签页中找到它们。",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "排序方式",
    "Created (newest first)": "创建时间（最新优先）",
    "Alphabetical (A–Z)": "字母顺序（A–Z）",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "编辑“{title}”",
    "View \"{title}\" larger": "放大查看“{title}”",
    "native": "原始尺寸",
    "failed to read file": "无法读取文件",
    "File to upload": "要上传的文件",
    "Choose file": "选择文件",
    "No file chosen": "未选择文件",
    "Alt text (optional)": "替代文本（可选）",
    "Uploading…": "上传中…",
    Upload: "上传",
    "No media uploaded yet.": "尚未上传任何媒体内容。",
    "Use Upload image above to add your first file.": "使用上方的“上传图片”添加第一个文件。",
    "Preview not available": "预览不可用",
    "Untitled asset": "未命名资源",
    "Download original": "下载原始文件",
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
