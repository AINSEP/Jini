import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "屬性", "e.g. Enter your work email": "例如：輸入您的工作電子郵件", "Existing fields cannot be removed once created": "既有欄位建立後無法移除", "Loading submission…": "正在載入提交內容…", "Loading submissions…": "正在載入提交內容…", "Form sections": "表單區段", "Loading form…": "正在載入表單…", "Loading forms…": "正在載入表單…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "未知欄位",

    "Created / Updated": "建立 / 更新",
    "Created {created} · Updated {updated}": "建立於 {created} · 更新於 {updated}",
    "Created {date}": "建立於 {date}",
    "Updated {date}": "更新於 {date}",
    "Builder": "建構工具",
    "HTML": "HTML",
    "Form authoring mode": "表單編寫模式",
    "Form HTML": "表單 HTML",
    "Copy HTML embed": "複製 HTML 嵌入碼",
    "Copied!": "已複製！",
    "Could not copy embed": "無法複製嵌入碼",
    "Send": "傳送",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "此表單在你開啟後已被變更。請重新載入以查看最新版本。",
    "Reload form": "重新載入表單",
    "Reloading discards your unsaved changes.": "重新載入將捨棄你尚未儲存的變更。",
    "Create form": "建立表單",
    Form: "表單",
    "Configure a new form's fields.": "設定新表單的欄位。",
    "Configure this form's fields, or review its submissions.": "設定此表單的欄位,或檢視其提交內容。",
    Submissions: "提交內容",
    "Back to forms": "返回表單",
    "Actions for form \"{name}\"": "表單\"{name}\"的操作",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "移到資源回收筒？",
    "Move to trash": "移到資源回收筒",
    Move: "將",
    "to trash? It will disappear from the site and from this list.": "移到資源回收筒？它將從網站和此清單中消失。",
    "Field attributes —": "欄位屬性 —",
    "CSS classes": "CSS 類別",
    "HTML attributes": "HTML 屬性",
    Value: "值",
    Remove: "移除",
    "Add attribute": "新增屬性",
    ID: "ID",
    Type: "類型",
    Req: "必填",
    "Max length": "最大長度",
    "Add field": "新增欄位",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "短文字", "段落", "電子郵件", "電話", "網址", "數字", "滑桿", "日期", "時間", "日期和時間",
    "下拉選單", "多選清單", "選項按鈕", "核取方塊", "核取方塊群組", "切換開關", "檔案上傳", "隱藏值",
    "文字", "選項類", "數字和日期", "其他",
    "欄位設定 —", "欄位「{name}」的設定", "CSS 類別和 HTML 屬性", "必填", "設定", "預留位置文字",
    "說明文字", "顯示在欄位下方，並由螢幕閱讀器朗讀。", "選項",
    "標籤是訪客看到的內容。值是提交時儲存的內容；在你編輯之前，它會跟隨標籤變化。",
    "選項 {n} 的標籤", "選項 {n} 的值", "預設選取選項 {n}", "上移選項 {n}", "下移選項 {n}", "移除選項 {n}", "新增選項",
    "預設值", "預設勾選", "無", "長度", "最小長度", "最小", "最大", "格式規則",
    "選填。整個回答必須相符，例如 [0-9]+ 表示僅限數字。不支援群組、| 和多次重複。",
    "範圍", "間距", "檔案", "全部不勾選即接受所有安全類型：圖片、影片和 PDF。", "圖片", "影片", "PDF", "大小上限（MB）",
    "長度必須是整數。", "最小值不能大於最大值。", "不支援此格式規則。", "請為最小值、最大值和間距輸入數字。",
    "間距必須大於 0。", "請至少新增一個選項。", "每個選項都需要標籤和唯一的值。", "預設值必須是數字。", "大小上限為 10 MB。",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["捨棄未儲存的變更？", "此表單的變更尚未儲存。", "捨棄變更", "繼續編輯",
    "類別不受限制，例如 Tailwind md:col-span-2。屬性名稱必須是 aria-*、data-* 或安全的版面配置屬性；onclick 等事件處理常式會被拒絕。"];

export const FORMS_LIST_I18N = {
    Back: "返回",
    Content: "內容",
    Forms: "表單",
    "Manage the forms embedded across the site and their submissions.": "管理站台中嵌入的表單及其提交內容。",
    "New form": "新增表單",
    "No forms yet.": "尚無表單。",
    "Create your first form to start collecting submissions.": "建立您的第一個表單以開始收集提交內容。",
    Slug: "網址別名",
    Fields: "欄位",
    Notify: "通知",
    off: "關閉",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "回覆傳送到哪裡",
    "正在載入表單提供者…",
    "回覆會儲存在本網站的收件匣。",
    "回覆會依照表單欄位檢查。",
    "垃圾訊息防護已開啟。",
    "系統會阻擋機器人與重複送出。預設情況下,訪客每分鐘最多可送出同一表單 5 次,且開啟表單至少 1 秒後才能送出。",
    "匯出的頁面防護可能較弱。如果您自行撰寫內嵌程式碼,請保留複製的 HTML 中的隱藏欄位。",
    "變更此項後,欄位與先前的回覆會保留。之後請重新發布所有顯示此表單的頁面。",
    "此表單無法收集回覆,因為其表單提供者已關閉或發生錯誤。請在「外掛程式」中啟用其外掛程式,或選擇其他表單提供者。已儲存的選擇會保留,其他變更仍可儲存。",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "返回提交內容",
    "Submitted at": "提交時間",
    "Schema hash": "結構雜湊值",
    "Technical details": "技術詳細資料",
    "Source IP": "來源 IP",
    "Delete submission": "刪除提交內容",
    "Confirm delete": "確認刪除",
    "Delete permanently?": "永久刪除？",
    "This cannot be undone.": "此操作無法復原。",
    "It will disappear from this list. You can restore it from the Trash.": "它將從此清單中消失。你可以從資源回收筒還原它。",
    View: "檢視",
    "Load more": "載入更多",
    "Loading…": "載入中…",
    "No submissions yet.": "尚無提交內容。",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "zh-TW": FIELD_SETTINGS_TRANSLATIONS } })["zh-TW"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "zh-TW": FORMS_LEAVE_GUARD_TRANSLATIONS } })["zh-TW"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "zh-TW": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["zh-TW"],
};
