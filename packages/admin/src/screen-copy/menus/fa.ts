
export const MENUS_LIST_I18N = {
    "Loading menus…": "در حال بارگذاری منوها…",
    "Build navigation menus for your theme's header and footer.": "برای سرصفحه و پاورقی قالب خود منوهای پیمایش بسازید.",
    Content: "محتوا",
    Menus: "منوها",
    "Add New": "افزودن جدید",
    "No menus yet.": "هنوز منویی وجود ندارد.",
    "Create your first menu to get started.": "اولین منوی خود را بسازید تا شروع کنید.",
    Actions: "عملیات",
    "Move to trash?": "به زباله‌دان منتقل شود؟",
    "Move to trash": "انتقال به زباله‌دان",
    'Move "{title}" to trash?': "\"{title}\" به زباله‌دان منتقل شود؟",
    "This item changed since you loaded it. Reload and try again.": "این مورد از زمان بارگذاری تغییر کرده است. صفحه را تازه‌سازی کرده و دوباره امتحان کنید.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "در حال بارگذاری منو…",
    "Menu slug": "شناسهٔ منو در نشانی",
    Back: "بازگشت",
    "New menu": "منوی جدید",
    "Edit menu": "ویرایش منو",
    "Build this menu's items and where each one links to.": "موارد این منو و مقصد لینک هرکدام را مشخص کنید.",
    "Menu title": "عنوان منو",
    URL: "URL",
    Route: "مسیر",
    Entry: "ورودی",
    Term: "اصطلاح",
    "+ child": "+ زیرمجموعه",
    "+ Add item": "+ افزودن مورد",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "این منو هنگام ویرایش شما تغییر کرد. ویرایش‌هایتان همچنان اینجاست. پیش از بارگیری دوباره آن‌ها را کپی کنید.",
    "This menu is no longer available. Copy your edits before leaving.": "این منو دیگر در دسترس نیست. پیش از خروج ویرایش‌هایتان را کپی کنید.",
    "failed to load menu": "بارگیری منو ناموفق بود",
    "Remove \"{label}\"? This will also remove {count} nested item.": "«{label}» حذف شود؟ {count} مورد تودرتو نیز حذف می‌شود.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "«{label}» حذف شود؟ {count} مورد تودرتو نیز حذف می‌شود.",
    "this item": "این مورد",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "نام مسیر",
    "route name": "نام مسیر",
    "Entry ID": "شناسهٔ ورودی",
    "entry id": "شناسهٔ ورودی",
    "Term ID": "شناسهٔ اصطلاح",
    "term id": "شناسهٔ اصطلاح",
    "Taxonomy": "رده‌بندی",
    "taxonomy": "رده‌بندی",
    "Item label": "برچسب مورد",
    "Link type": "نوع پیوند",
    "Move up": "انتقال به بالا",
    "Move item up": "انتقال مورد به بالا",
    "Move down": "انتقال به پایین",
    "Move item down": "انتقال مورد به پایین",
    "Add child item": "افزودن مورد فرعی",
    "Remove item": "حذف مورد",
    "Choose a parent": "انتخاب مورد والد",
    "Move to parent": "انتقال زیر والد",
    "Move to top level": "انتقال به بالاترین سطح",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "کپی کد جاسازی HTML",
    Options: "گزینه‌ها",
    HTML: "HTML",
    "Menu HTML": "HTML منو",
    "Menu editor mode": "حالت ویرایشگر منو",
    "Copied!": "کپی شد!",
    "Could not copy embed": "کد جاسازی کپی نشد",
    Advanced: "پیشرفته",
    "CSS class": "کلاس CSS",
    Icon: "نماد",
    Description: "توضیحات",
    "Link rel": "ویژگی rel پیوند",
    "Open in new tab": "باز کردن در زبانه‌ی جدید",
  };

export const PAGE_LINK_COPY = ["صفحه","یک صفحه انتخاب کنید…","صفحه منتشر نشده است"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
