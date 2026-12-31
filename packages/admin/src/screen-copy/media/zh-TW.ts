
export const MEDIA_ADDONS_I18N = {
    Close: "關閉", "Previous asset": "上一個素材", "Next asset": "下一個素材", Media: "媒體", "Loading media…": "正在載入媒體…", "Remote image URL": "遠端圖片 URL", "Import from URL": "從 URL 匯入", "Importing…": "正在匯入…", "Imported image alt text (optional)": "匯入圖片的替代文字（選填）", "Could not import media.": "無法匯入媒體。",
    "Created by": "建立者", Unknown: "未知", Provider: "供應商", Model: "模型", "Upload image": "上傳圖片", Import: "匯入", "Enter an https:// image URL.": "請輸入 https:// 圖片 URL。",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "現在移到垃圾桶的項目將在 {days} 天後永久刪除。先前移入的項目保留其所在列顯示的日期。", "Kept until deleted": "保留至手動刪除", "{days} days left": "剩餘 {days} 天", "Trash is empty.": "垃圾桶是空的。", "Media you trash appears here.": "移到垃圾桶的媒體會顯示在這裡。", Restore: "還原", "failed to restore": "還原失敗", "Long image": "長圖",
    "That media item wasn't found.": "找不到該媒體項目。", "Extra large": "特大", "Size": "大小", "Small": "小", "Medium": "中", "Large": "大", "Upload video": "上傳影片", "Upload image or video": "上傳圖片或影片",
    "Video captions": "影片字幕", "WebVTT file": "WebVTT 檔案", "No captions": "無字幕", "Could not load caption files.": "無法載入字幕檔案。", "Caption language": "字幕語言", "Caption label": "字幕標籤", "This file is too large to upload here. The limit is {limit} MiB.": "此檔案太大，無法在此上傳。上限為 {limit} MiB。", "more media could not be loaded": "無法載入更多媒體",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "永久刪除？",
    "Delete permanently": "永久刪除",
    "Permanently delete": "永久刪除",
    "This cannot be undone.": "此操作無法復原。",
    "Close editing": "關閉編輯",
    "Edit metadata": "編輯中繼資料",
    Trash: "資源回收筒",
    Edit: "編輯",
    Replace: "取代",
    Remove: "移除",
    "Media unavailable": "媒體無法使用",
    "Broken media reference": "媒體參照已損毀",
    "Edit this instance": "編輯此實例",
    "Actions for \"{title}\"": "\"{title}\"的操作",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "編輯中",
    Title: "標題",
    Alt: "替代文字",
    Slug: "網址別名",
    Caption: "說明文字",
    Credit: "版權資訊",
    "Width (px)": "寬度（px）",
    "Height (px)": "高度（px）",
    "CSS class (optional)": "CSS 類別（選填）",
    "File URL": "檔案網址",
    "Embed code": "嵌入程式碼",
    sha256: "sha256",
    Copied: "已複製",
    Copy: "複製",
    "Saving…": "儲存中…",
    Save: "儲存",
    Cancel: "取消",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "選取{title}",
    "{count} selected": "已選取 {count} 項",
    "Move to Trash": "移至垃圾桶",
    "failed to load media": "媒體載入失敗",
    "upload failed": "上傳失敗",
    "delete failed": "刪除失敗",
    "failed to save media metadata": "媒體中繼資料儲存失敗",
    "Drop the file to upload": "放開檔案即可上傳",
    "This file type can't be uploaded here.": "此類型的檔案無法在此處上傳。",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML 屬性（選填）",
    "Event handler attributes like '{attribute}' are not allowed.": "不允許使用事件處理程序屬性，如「{attribute}」。",
    "'{attribute}' cannot use a javascript: value.": "「{attribute}」不能使用 javascript: 值。",
    "'{attribute}' cannot use an unsafe style value.": "「{attribute}」不能使用不安全的樣式值。",
    "Could not parse HTML attributes near '{fragment}'.": "無法解析「{fragment}」附近的 HTML 屬性。",
    "'{attribute}' is not an allowed HTML attribute.": "「{attribute}」不是允許的 HTML 屬性。",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "內容",
    "Upload and manage image and video assets used across the site.":
      "上傳並管理整個網站使用的圖片和影片資源。",
    All: "全部",
    Images: "圖片",
    Videos: "影片",
    "External Providers": "外部服務商",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "還沒有圖片。",
    "No videos yet.": "還沒有影片。",
    "Uploaded images appear here once you add them.": "上傳的圖片會顯示在這裡。",
    "Uploaded videos appear here once you add them.": "上傳的影片會顯示在這裡。",
    "Some items have no detected type and aren't shown in this tab.": "部分項目未偵測到類型，未在此標籤頁中顯示。",
    "You can find them on the All tab.": "您可以在「全部」標籤頁中找到它們。",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "排序方式",
    "Created (newest first)": "建立時間（最新優先）",
    "Alphabetical (A–Z)": "字母順序（A–Z）",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "編輯「{title}」",
    "View \"{title}\" larger": "放大檢視「{title}」",
    "native": "原始尺寸",
    "failed to read file": "無法讀取檔案",
    "File to upload": "要上傳的檔案",
    "Choose file": "選擇檔案",
    "No file chosen": "未選擇檔案",
    "Alt text (optional)": "替代文字（選填）",
    "Uploading…": "上傳中…",
    Upload: "上傳",
    "No media uploaded yet.": "尚未上傳任何媒體內容。",
    "Use Upload image above to add your first file.": "使用上方的「上傳圖片」新增第一個檔案。",
    "Preview not available": "預覽不可用",
    "Untitled asset": "未命名素材",
    "Download original": "下載原始檔案",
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
