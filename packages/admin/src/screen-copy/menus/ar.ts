
export const MENUS_LIST_I18N = {
    "Loading menus…": "جارٍ تحميل القوائم…",
    "Build navigation menus for your theme's header and footer.": "أنشئ قوائم تنقّل لرأس قالبك وتذييله.",
    Content: "المحتوى",
    Menus: "القوائم",
    "Add New": "إضافة جديد",
    "No menus yet.": "لا توجد قوائم بعد.",
    "Create your first menu to get started.": "أنشئ أول قائمة لديك للبدء.",
    Actions: "إجراءات",
    "Move to trash?": "هل تريد النقل إلى سلة المهملات؟",
    "Move to trash": "نقل إلى سلة المهملات",
    'Move "{title}" to trash?': "هل تريد نقل \"{title}\" إلى سلة المهملات؟",
    "This item changed since you loaded it. Reload and try again.": "تغيّر هذا العنصر منذ تحميله. يُرجى التحديث والمحاولة مرة أخرى.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "جارٍ تحميل القائمة…",
    "Menu slug": "معرّف القائمة في الرابط",
    Back: "رجوع",
    "New menu": "قائمة جديدة",
    "Edit menu": "تعديل القائمة",
    "Build this menu's items and where each one links to.": "أنشئ عناصر هذه القائمة وحدِّد وجهة كل رابط.",
    "Menu title": "عنوان القائمة",
    URL: "الرابط",
    Route: "المسار",
    Entry: "الإدخال",
    Term: "المصطلح",
    "+ child": "+ عنصر فرعي",
    "+ Add item": "+ إضافة عنصر",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "تغيرت هذه القائمة أثناء تعديلك لها. تعديلاتك لا تزال هنا. انسخها قبل إعادة التحميل.",
    "This menu is no longer available. Copy your edits before leaving.": "لم تعد هذه القائمة متاحة. انسخ تعديلاتك قبل المغادرة.",
    "failed to load menu": "تعذر تحميل القائمة",
    "Remove \"{label}\"? This will also remove {count} nested item.": "إزالة \"{label}\"؟ سيؤدي ذلك أيضًا إلى إزالة {count} من العناصر المتداخلة.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "إزالة \"{label}\"؟ سيؤدي ذلك أيضًا إلى إزالة {count} من العناصر المتداخلة.",
    "this item": "هذا العنصر",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "اسم المسار",
    "route name": "اسم المسار",
    "Entry ID": "معرّف الإدخال",
    "entry id": "معرّف الإدخال",
    "Term ID": "معرّف المصطلح",
    "term id": "معرّف المصطلح",
    "Taxonomy": "التصنيف",
    "taxonomy": "التصنيف",
    "Item label": "تسمية العنصر",
    "Link type": "نوع الرابط",
    "Move up": "نقل لأعلى",
    "Move item up": "نقل العنصر لأعلى",
    "Move down": "نقل لأسفل",
    "Move item down": "نقل العنصر لأسفل",
    "Add child item": "إضافة عنصر فرعي",
    "Remove item": "إزالة العنصر",
    "Choose a parent": "اختر العنصر الأصل",
    "Move to parent": "نقل تحت الأصل",
    "Move to top level": "نقل إلى المستوى الأعلى",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "نسخ كود تضمين HTML",
    Options: "الخيارات",
    HTML: "HTML",
    "Menu HTML": "HTML القائمة",
    "Menu editor mode": "وضع محرر القائمة",
    "Copied!": "تم النسخ!",
    "Could not copy embed": "تعذر نسخ كود التضمين",
    Advanced: "متقدم",
    "CSS class": "فئة CSS",
    Icon: "أيقونة",
    Description: "الوصف",
    "Link rel": "سمة rel للرابط",
    "Open in new tab": "فتح في علامة تبويب جديدة",
  };

export const PAGE_LINK_COPY = ["صفحة","اختر صفحة…","الصفحة غير منشورة"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
