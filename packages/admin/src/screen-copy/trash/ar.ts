
export const TRASH_I18N_B = {
    "Email template": "قالب بريد إلكتروني",
    "Select every item shown": "تحديد كل العناصر المعروضة",
    'Select "{title}"': 'تحديد "{title}"',
    Restore: "استعادة",
    Refresh: "تحديث",
    "Refreshing…": "جارٍ التحديث…",
    "Delete permanently?": "حذف نهائي؟",
    "{count} item(s) will be deleted permanently. This cannot be undone.":
      "سيتم حذف {count} عنصر نهائيًا. لا يمكن التراجع عن هذا الإجراء.",
    Deleted: "تم الحذف",
    "Deleted by": "حذف بواسطة",
    "Deleted user": "مستخدم محذوف",
    "Unknown": "غير معروف",
    System: "النظام",
    "AI": "الذكاء الاصطناعي",
    "Days left": "الأيام المتبقية",
    "Kept until deleted": "يُحتفظ به حتى يتم حذفه",
    "{count} selected": "{count} محدد",
    "Loading the Trash…": "جارٍ تحميل سلة المهملات…",
    "The Trash is empty.": "سلة المهملات فارغة.",
    "Load more": "تحميل المزيد",
    "Loading…": "جارٍ التحميل…",
    "Each item shows how many days it has left.":
      "يعرض كل عنصر عدد الأيام المتبقية له.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.":
      "تُحذف العناصر المنقولة الآن إلى سلة المهملات نهائيًا بعد {days} يومًا. تحتفظ العناصر السابقة بالتاريخ المعروض في صفها.",
    "Deleted items wait here so you can restore them until their days run out. Collection entries aren't kept in Trash. Deleted theme files go to the theme's own trash — ask the assistant to restore them.":
      "تنتظر العناصر المحذوفة هنا لتتمكن من استعادتها حتى تنتهي أيامها. لا تُحفظ عناصر المجموعات في سلة المهملات. تنتقل ملفات القالب المحذوفة إلى سلة مهملات القالب نفسه — اطلب من المساعد استعادتها.",
    // "Widgets" deliberately does not reuse `admin-nav-i18n.ts`'s own choice ("العناصر", literally
    // "the elements") — that word is also the natural translation of this same sentence's
    // "Collection entries" ("عناصر المجموعات"), and placing both back to back would read as the same
    // noun twice for two different concepts. "الودجت" (the transliterated loanword) is used instead;
    // see this file's own header note and the handoff.
    Post: "مقالة",
    Page: "صفحة",
    Comment: "التعليق",
    Media: "الوسائط",
    Redirect: "إعادة توجيه",
    Form: "نموذج",
    "Form submission": "إرسال نموذج",
    Widget: "ودجت",
    Menu: "قائمة",
    Term: "المصطلح",
    Taxonomy: "تصنيف",
    Plugin: "إضافة",
    User: "مستخدم",
    Member: "عضو",
    Theme: "قالب",
    "Shared across all workspaces on this site.": "مشتركة بين جميع مساحات العمل في هذا الموقع.",
    "Restored.": "تمت الاستعادة.",
    "Nothing was restored.": "لم تتم استعادة أي شيء.",
    "Nothing was deleted.": "لم يتم حذف أي شيء.",
    "Items still in use were not deleted.": "لم تُحذف العناصر التي لا تزال قيد الاستخدام.",
    "Deleted permanently.": "تم الحذف نهائيًا.",
    "You do not have permission for this item.": "ليس لديك إذن لهذا العنصر.",
    "It is no longer in the Trash.": "لم يعد موجودًا في سلة المهملات.",
    "It was already gone.": "كان قد اختفى بالفعل.",
    "It changed since it was deleted. Reload and try again.": "تغيّر منذ حذفه. أعد التحميل وحاول مرة أخرى.",
    "Its section is not installed, so it cannot be handled here.": "قسمه غير مثبت، لذا لا يمكن التعامل معه هنا.",
    "failed to load the Trash": "تعذّر تحميل سلة المهملات",
    "failed to restore": "تعذّرت الاستعادة",
    "failed to delete permanently": "تعذّر الحذف النهائي",
  };

export const copy = {
  ...TRASH_I18N_B,
};
