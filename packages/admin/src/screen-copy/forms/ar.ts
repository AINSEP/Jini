import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "سمة", "e.g. Enter your work email": "مثال: أدخل بريد عملك الإلكتروني", "Existing fields cannot be removed once created": "لا يمكن إزالة الحقول الموجودة بعد إنشائها", "Loading submission…": "جارٍ تحميل الإرسال…", "Loading submissions…": "جارٍ تحميل الإرسالات…", "Form sections": "أقسام النموذج", "Loading form…": "جارٍ تحميل النموذج…", "Loading forms…": "جارٍ تحميل النماذج…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "حقل غير معروف",

    "Created / Updated": "الإنشاء / التحديث",
    "Created {created} · Updated {updated}": "أُنشئ {created} · حُدّث {updated}",
    "Created {date}": "أُنشئ {date}",
    "Updated {date}": "حُدّث {date}",
    "Builder": "منشئ النماذج",
    "HTML": "HTML",
    "Form authoring mode": "وضع تحرير النموذج",
    "Form HTML": "HTML النموذج",
    "Copy HTML embed": "نسخ كود تضمين HTML",
    "Copied!": "تم النسخ!",
    "Could not copy embed": "تعذر نسخ كود التضمين",
    "Send": "إرسال",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "تغيّر هذا النموذج منذ أن فتحته. أعد تحميله لرؤية أحدث إصدار.",
    "Reload form": "إعادة تحميل النموذج",
    "Reloading discards your unsaved changes.": "تؤدي إعادة التحميل إلى تجاهل تغييراتك غير المحفوظة.",
    "Create form": "إنشاء نموذج",
    Form: "نموذج",
    "Configure a new form's fields.": "اضبط حقول النموذج الجديد.",
    "Configure this form's fields, or review its submissions.": "اضبط حقول هذا النموذج، أو راجع إرسالاته.",
    Submissions: "الإرسالات",
    "Back to forms": "العودة إلى النماذج",
    "Actions for form \"{name}\"": "إجراءات لنموذج \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "هل تريد النقل إلى سلة المهملات؟",
    "Move to trash": "نقل إلى سلة المهملات",
    Move: "هل تريد نقل",
    "to trash? It will disappear from the site and from this list.": "إلى سلة المهملات؟ ستختفي من الموقع ومن هذه القائمة.",
    "Field attributes —": "خصائص الحقل —",
    "CSS classes": "فئات CSS",
    "HTML attributes": "خصائص HTML",
    Value: "القيمة",
    Remove: "إزالة",
    "Add attribute": "إضافة خاصية",
    ID: "المعرّف",
    Type: "النوع",
    Req: "مطلوب",
    "Max length": "الحد الأقصى للطول",
    "Add field": "إضافة حقل",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "نص قصير", "فقرة", "البريد الإلكتروني", "الهاتف", "عنوان الموقع", "رقم", "شريط تمرير", "التاريخ", "الوقت", "التاريخ والوقت",
    "قائمة منسدلة", "قائمة متعددة الاختيار", "أزرار اختيار", "مربع اختيار", "مربعات اختيار", "مفتاح تبديل", "رفع ملف", "قيمة مخفية",
    "نص", "اختيارات", "أرقام وتواريخ", "أخرى",
    "إعدادات الحقل —", "إعدادات الحقل \"{name}\"", "فئات CSS وسمات HTML", "مطلوب", "الإعدادات", "نص توضيحي",
    "نص المساعدة", "يظهر أسفل الحقل وتقرؤه قارئات الشاشة.", "الخيارات",
    "التسمية هي ما يراه الزوار. القيمة هي ما يُحفظ مع الإرسال، وتتبع التسمية حتى تعدّلها.",
    "تسمية الخيار {n}", "قيمة الخيار {n}", "الخيار {n} محدد افتراضيًا", "نقل الخيار {n} لأعلى", "نقل الخيار {n} لأسفل", "إزالة الخيار {n}", "إضافة خيار",
    "الافتراضي", "محدد افتراضيًا", "لا شيء", "الطول", "الحد الأدنى للطول", "الأدنى", "الأقصى", "النمط",
    "اختياري. يجب أن تطابق الإجابة بالكامل، مثل [0-9]+ للأرقام فقط. المجموعات و| والتكرار أكثر من مرة غير مدعومة.",
    "النطاق", "الخطوة", "الملفات", "اترك الكل دون تحديد لقبول كل الأنواع الآمنة: الصور والفيديو وPDF.", "الصور", "الفيديوهات", "PDF", "الحجم الأقصى (ميغابايت)",
    "يجب أن يكون الطول عددًا صحيحًا.", "يجب ألا يتجاوز الحد الأدنى الحد الأقصى.", "هذا النمط غير مدعوم.", "أدخل أرقامًا للأدنى والأقصى والخطوة.",
    "يجب أن تكون الخطوة أكبر من 0.", "أضف خيارًا واحدًا على الأقل.", "يحتاج كل خيار إلى تسمية وقيمة فريدة.", "يجب أن تكون القيمة الافتراضية رقمًا.", "الحجم الأقصى 10 ميغابايت.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["تجاهل التغييرات غير المحفوظة؟", "لم يتم حفظ تغييراتك على هذا النموذج.", "تجاهل التغييرات", "متابعة التحرير",
    "الفئات غير مقيّدة، مثل Tailwind md:col-span-2. يجب أن تكون أسماء السمات aria-* أو data-* أو سمة تخطيط آمنة؛ تُرفض معالجات الأحداث مثل onclick."];

export const FORMS_LIST_I18N = {
    Back: "رجوع",
    Content: "المحتوى",
    Forms: "النماذج",
    "Manage the forms embedded across the site and their submissions.": "أدر النماذج المضمّنة عبر الموقع وعمليات إرسالها.",
    "New form": "نموذج جديد",
    "No forms yet.": "لا توجد نماذج بعد.",
    "Create your first form to start collecting submissions.": "أنشئ أول نموذج لديك لتبدأ بجمع الإرسالات.",
    Slug: "الرابط المختصر",
    Fields: "الحقول",
    Notify: "إشعار",
    off: "إيقاف",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "أين تذهب الإجابات",
    "جارٍ تحميل موفّري النماذج…",
    "تُحفظ الإجابات في صندوق الوارد الخاص بهذا الموقع.",
    "يتم التحقق من الإجابات وفق حقول نموذجك.",
    "الحماية من الرسائل المزعجة مفعّلة.",
    "تُحظر الروبوتات وعمليات الإرسال المتكررة. افتراضيًا يمكن للزائر إرسال النموذج حتى 5 مرات في الدقيقة، وليس قبل ثانية واحدة من فتحه.",
    "قد تكون الصفحات التي تصدّرها أقل حماية. إذا كتبت شيفرة التضمين بنفسك، فأبقِ الحقول المخفية الموجودة في HTML المنسوخ.",
    "إذا غيّرت هذا، فستبقى حقولك وإجاباتك السابقة. ثم أعد نشر كل صفحة تعرض هذا النموذج.",
    "لا يمكن لهذا النموذج جمع الإجابات لأن موفّر النماذج متوقف أو لا يعمل. فعّل إضافته من «الإضافات» أو اختر موفّرًا آخر. يبقى اختيارك المحفوظ، ولا تزال التغييرات الأخرى تُحفظ.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "العودة إلى الإرسالات",
    "Submitted at": "أُرسل في",
    "Schema hash": "تجزئة المخطط",
    "Technical details": "التفاصيل الفنية",
    "Source IP": "عنوان IP المصدر",
    "Delete submission": "حذف الإرسال",
    "Confirm delete": "تأكيد الحذف",
    "Delete permanently?": "حذف نهائي؟",
    "This cannot be undone.": "لا يمكن التراجع عن هذا الإجراء.",
    "It will disappear from this list. You can restore it from the Trash.": "ستختفي من هذه القائمة. يمكنك استعادتها من سلة المهملات.",
    View: "عرض",
    "Load more": "تحميل المزيد",
    "Loading…": "جارٍ التحميل…",
    "No submissions yet.": "لا توجد إرسالات بعد.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "ar": FIELD_SETTINGS_TRANSLATIONS } })["ar"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "ar": FORMS_LEAVE_GUARD_TRANSLATIONS } })["ar"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "ar": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["ar"],
};
