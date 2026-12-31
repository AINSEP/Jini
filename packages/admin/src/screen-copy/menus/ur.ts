
export const MENUS_LIST_I18N = {
    "Loading menus…": "مینو لوڈ ہو رہے ہیں…",
    "Build navigation menus for your theme's header and footer.":
      "اپنے تھیم کے ہیڈر اور فوٹر کے لیے نیویگیشن مینوز بنائیں۔",
    Content: "مواد",
    Menus: "مینوز",
    "Add New": "نیا شامل کریں",
    "No menus yet.": "ابھی تک کوئی مینو نہیں ہے۔",
    "Create your first menu to get started.": "شروع کرنے کے لیے اپنا پہلا مینو بنائیں۔",
    Title: "عنوان",
    Status: "حیثیت",
    Actions: "اقدامات",
    "Move to trash?": "ردی کی ٹوکری میں بھیجیں؟",
    "Move to trash": "ردی کی ٹوکری میں بھیجیں",
    'Move "{title}" to trash?': "\"{title}\" کو ردی کی ٹوکری میں بھیجیں؟",
    "This item changed since you loaded it. Reload and try again.": "یہ آئٹم لوڈ ہونے کے بعد تبدیل ہو چکا ہے۔ ریفریش کریں اور دوبارہ کوشش کریں۔",
    Trash: "ردی کی ٹوکری",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "مینو لوڈ ہو رہا ہے…",
    "Menu slug": "مینو کا سلگ",
    Back: "پیچھے",
    "New menu": "نیا مینو",
    "Edit menu": "مینو میں ترمیم کریں",
    "Build this menu's items and where each one links to.":
      "اس مینو کے آئٹمز بنائیں اور طے کریں کہ ہر ایک کہاں لنک کرتا ہے۔",
    Save: "محفوظ کریں",
    "Menu title": "مینو کا عنوان",
    Label: "لیبل",
    URL: "URL",
    Route: "روٹ",
    Entry: "اندراج",
    Term: "اصطلاح",
    "+ child": "+ ذیلی آئٹم",
    "+ Add item": "+ آئٹم شامل کریں",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "آپ کی ترمیم کے دوران یہ مینو تبدیل ہو گیا۔ آپ کی ترامیم اب بھی یہاں ہیں۔ دوبارہ لوڈ کرنے سے پہلے انہیں کاپی کر لیں۔",
    "This menu is no longer available. Copy your edits before leaving.": "یہ مینو اب دستیاب نہیں ہے۔ جانے سے پہلے اپنی ترامیم کاپی کر لیں۔",
    "failed to load menu": "مینو لوڈ نہیں ہو سکا",
    "Remove \"{label}\"? This will also remove {count} nested item.": "\"{label}\" ہٹائیں؟ اس سے {count} ذیلی آئٹم بھی ہٹ جائے گا۔",
    "Remove \"{label}\"? This will also remove {count} nested items.": "\"{label}\" ہٹائیں؟ اس سے {count} ذیلی آئٹمز بھی ہٹ جائیں گے۔",
    "this item": "یہ آئٹم",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "روٹ کا نام",
    "route name": "روٹ کا نام",
    "Entry ID": "اندراج کی شناخت",
    "entry id": "اندراج کی شناخت",
    "Term ID": "اصطلاح کی شناخت",
    "term id": "اصطلاح کی شناخت",
    "Taxonomy": "درجہ بندی",
    "taxonomy": "درجہ بندی",
    "Item label": "آئٹم کا لیبل",
    "Link type": "لنک کی قسم",
    "Move up": "اوپر منتقل کریں",
    "Move item up": "آئٹم اوپر منتقل کریں",
    "Move down": "نیچے منتقل کریں",
    "Move item down": "آئٹم نیچے منتقل کریں",
    "Add child item": "ذیلی آئٹم شامل کریں",
    "Remove item": "آئٹم ہٹائیں",
    "Choose a parent": "بنیادی آئٹم منتخب کریں",
    "Move to parent": "بنیادی آئٹم کے تحت منتقل کریں",
    "Move to top level": "سب سے اوپری سطح پر منتقل کریں",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML ایمبیڈ کاپی کریں",
    Options: "اختیارات",
    HTML: "HTML",
    "Menu HTML": "مینو HTML",
    "Menu editor mode": "مینو ایڈیٹر موڈ",
    "Copied!": "کاپی ہو گیا!",
    "Could not copy embed": "ایمبیڈ کاپی نہیں ہو سکا",
    Advanced: "اعلیٰ ترتیبات",
    "CSS class": "CSS کلاس",
    Icon: "آئیکن",
    Description: "تفصیل",
    "Link rel": "لنک rel ایٹریبیوٹ",
    "Open in new tab": "نئے ٹیب میں کھولیں",
  };

export const PAGE_LINK_COPY = ["صفحہ","ایک صفحہ منتخب کریں…","صفحہ شائع نہیں ہوا"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
