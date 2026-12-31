
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "لا توجد تصنيفات بعد",
    "Copy HTML embed": "نسخ كود تضمين HTML",
    "Copied!": "تم النسخ!",
    "Could not copy embed": "تعذر نسخ كود التضمين",
    Content: "المحتوى",
    "Categories & Tags": "الفئات والوسوم",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "نظّم المحتوى باستخدام التصنيفات والمصطلحات — الفئات والوسوم وأي تسلسل هرمي مخصص تحدّده.",
    "New taxonomy": "تصنيف جديد",
    "+ Add term": "+ إضافة مصطلح",
    "New term in {name}": "مصطلح جديد في {name}",
    "Term name": "اسم المصطلح",
    "(top level)": "(المستوى الأعلى)",
    "Add term": "إضافة مصطلح",
    Hierarchical: "هرمي",
    "Create taxonomy": "إنشاء تصنيف",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "دمج مع مصطلح آخر",
    "Choose a term…": "اختر مصطلحًا…",
    "Planning…": "جارٍ التخطيط…",
    "Plan merge": "تخطيط الدمج",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "سيؤدي هذا إلى نقل {count} تخصيص محتوى متداخل إلى المصطلح الهدف ودمج",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "معه. يؤدي التأكيد إلى إصدار رمز تنفيذ لمرة واحدة — لم يتم دمج أي شيء بعد.",
    "Confirming…": "جارٍ التأكيد…",
    "Confirm merge": "تأكيد الدمج",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "تم التأكيد. سيؤدي التنفيذ إلى دمج المصطلحات الآن — لا يمكن التراجع عن هذا الإجراء.",
    "Merging…": "جارٍ الدمج…",
    "Execute merge": "تنفيذ الدمج",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "الأصل",
    Version: "الإصدار",
    Rename: "إعادة التسمية",
    "Delete term": "حذف المصطلح",
    "Delete taxonomy": "حذف التصنيف",
    "Move to trash?": "هل تريد النقل إلى سلة المهملات؟",
    "Move to trash": "نقل إلى سلة المهملات",
    'Move "{name}" to trash?': "هل تريد نقل \"{name}\" إلى سلة المهملات؟",
    'Move "{name}" and its terms to trash?': "هل تريد نقل \"{name}\" ومصطلحاته إلى سلة المهملات؟",
    "No terms yet.": "لا توجد مصطلحات بعد.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "الاسم مطلوب.",
    "Failed to create taxonomy": "تعذّر إنشاء التصنيف",
    "Failed to create term": "تعذّر إنشاء المصطلح",
    "Renamed.": "تمت إعادة التسمية.",
    "Failed to rename term": "تعذّرت إعادة تسمية المصطلح",
    "failed to load taxonomies": "تعذّر تحميل التصنيفات",
    "Failed to delete term": "تعذّر حذف المصطلح",
    "Failed to delete taxonomy": "تعذّر حذف التصنيف",
    "Failed to plan the merge": "تعذّر تخطيط الدمج",
    "Failed to confirm the merge": "تعذّر تأكيد الدمج",
    "Failed to execute the merge": "تعذّر تنفيذ الدمج",
    "Actions for taxonomy \"{name}\"": "إجراءات لتصنيف \"{name}\"",
    "Actions for term \"{name}\"": "إجراءات لمصطلح \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "عرض المزيد", "Show less": "عرض أقل", "Search terms": "البحث في المصطلحات" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "اكتب اسمًا ثم اضغط Enter" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "حدّد التصنيفات والوسوم المناسبة، ثم احفظ.", "Save categories & tags": "حفظ التصنيفات والوسوم", "Categories & tags saved.": "تم حفظ التصنيفات والوسوم.", "Failed to save categories & tags": "تعذّر حفظ التصنيفات والوسوم", "Loading categories & tags…": "جارٍ تحميل التصنيفات والوسوم…", "Failed to load categories & tags": "تعذّر تحميل التصنيفات والوسوم" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
