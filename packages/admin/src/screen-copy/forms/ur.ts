import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "خصوصیت", "e.g. Enter your work email": "مثلاً اپنا دفتری ای میل درج کریں", "Existing fields cannot be removed once created": "موجودہ فیلڈز بننے کے بعد ہٹائے نہیں جا سکتے", "Loading submission…": "جمع کرانا لوڈ ہو رہا ہے…", "Loading submissions…": "جمع کرانے لوڈ ہو رہے ہیں…", "Form sections": "فارم کے حصے", "Loading form…": "فارم لوڈ ہو رہا ہے…", "Loading forms…": "فارمز لوڈ ہو رہے ہیں…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "نامعلوم فیلڈ",

    "Created / Updated": "تخلیق / تازہ کاری",
    "Created {created} · Updated {updated}": "تخلیق {created} · تازہ کاری {updated}",
    "Created {date}": "تخلیق {date}",
    "Updated {date}": "تازہ کاری {date}",
    "Builder": "فارم ساز",
    "HTML": "HTML",
    "Form authoring mode": "فارم کی تدوین کا طریقہ",
    "Form HTML": "فارم HTML",
    "Copy HTML embed": "HTML ایمبیڈ کاپی کریں",
    "Copied!": "کاپی ہو گیا!",
    "Could not copy embed": "ایمبیڈ کاپی نہیں ہو سکا",
    "Send": "بھیجیں",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "آپ کے کھولنے کے بعد یہ فارم تبدیل ہو گیا ہے۔ تازہ ترین ورژن دیکھنے کے لیے اسے دوبارہ لوڈ کریں۔",
    "Reload form": "فارم دوبارہ لوڈ کریں",
    "Reloading discards your unsaved changes.": "دوبارہ لوڈ کرنے سے آپ کی غیر محفوظ تبدیلیاں ختم ہو جائیں گی۔",
    "Create form": "فارم بنائیں",
    Form: "فارم",
    "Configure a new form's fields.": "نئے فارم کی فیلڈز کو ترتیب دیں۔",
    "Configure this form's fields, or review its submissions.": "اس فارم کی فیلڈز کو ترتیب دیں، یا اس کی اندراجات کا جائزہ لیں۔",
    Submissions: "اندراجات",
    "Back to forms": "فارمز پر واپس جائیں",
    "Actions for form \"{name}\"": "فارم \"{name}\" کے لیے کارروائیاں",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "ردی کی ٹوکری میں بھیجیں؟",
    "Move to trash": "ردی کی ٹوکری میں بھیجیں",
    Move: "کیا",
    "to trash? It will disappear from the site and from this list.": "کو ردی کی ٹوکری میں بھیجیں؟ یہ سائٹ اور اس فہرست سے غائب ہو جائے گا۔",
    "Field attributes —": "فیلڈ خصوصیات —",
    "CSS classes": "CSS کلاسز",
    "HTML attributes": "HTML خصوصیات",
    Value: "قدر",
    Remove: "ہٹائیں",
    "Add attribute": "خصوصیت شامل کریں",
    ID: "شناخت",
    Type: "قسم",
    Req: "لازمی",
    "Max length": "زیادہ سے زیادہ لمبائی",
    "Add field": "فیلڈ شامل کریں",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "مختصر متن", "پیراگراف", "ای میل", "فون", "ویب سائٹ کا پتہ", "نمبر", "سلائیڈر", "تاریخ", "وقت", "تاریخ اور وقت",
    "ڈراپ ڈاؤن", "متعدد انتخاب کی فہرست", "ریڈیو بٹن", "چیک باکس", "چیک باکسز", "ٹوگل سوئچ", "فائل اپ لوڈ", "پوشیدہ قدر",
    "متن", "انتخابات", "نمبر اور تاریخیں", "دیگر",
    "فیلڈ کی ترتیبات —", "فیلڈ \"{name}\" کی ترتیبات", "CSS کلاسیں اور HTML خصوصیات", "لازمی", "ترتیبات", "پلیس ہولڈر",
    "مدد کا متن", "فیلڈ کے نیچے دکھایا جاتا ہے اور اسکرین ریڈر اسے پڑھتے ہیں۔", "اختیارات",
    "لیبل وہ ہے جو زائرین دیکھتے ہیں۔ قدر وہ ہے جو جمع کرانے میں محفوظ ہوتی ہے؛ جب تک آپ اسے نہ بدلیں یہ لیبل کے ساتھ بدلتی ہے۔",
    "اختیار {n} کا لیبل", "اختیار {n} کی قدر", "اختیار {n} بطور طے شدہ منتخب", "اختیار {n} اوپر کریں", "اختیار {n} نیچے کریں", "اختیار {n} ہٹائیں", "اختیار شامل کریں",
    "طے شدہ", "بطور طے شدہ نشان زد", "کوئی نہیں", "لمبائی", "کم از کم لمبائی", "کم از کم", "زیادہ سے زیادہ", "پیٹرن",
    "اختیاری۔ پورا جواب مطابق ہونا چاہیے، مثلاً صرف ہندسوں کے لیے [0-9]+۔ گروپس، | اور ایک سے زیادہ تکرار معاون نہیں۔",
    "حد", "قدم", "فائلیں", "تمام محفوظ اقسام قبول کرنے کے لیے کوئی نشان نہ لگائیں: تصاویر، ویڈیو اور PDF۔", "تصاویر", "ویڈیوز", "PDF", "زیادہ سے زیادہ سائز (MB)",
    "لمبائی پورا عدد ہونی چاہیے۔", "کم از کم قدر زیادہ سے زیادہ سے بڑھ نہیں سکتی۔", "یہ پیٹرن معاون نہیں۔", "کم از کم، زیادہ سے زیادہ اور قدم کے لیے نمبر درج کریں۔",
    "قدم 0 سے بڑا ہونا چاہیے۔", "کم از کم ایک اختیار شامل کریں۔", "ہر اختیار کے لیے لیبل اور منفرد قدر ضروری ہے۔", "طے شدہ قدر نمبر ہونی چاہیے۔", "زیادہ سے زیادہ سائز 10 MB ہے۔",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["غیر محفوظ تبدیلیاں ترک کریں؟", "اس فارم میں آپ کی تبدیلیاں محفوظ نہیں ہوئیں۔", "تبدیلیاں ترک کریں", "ترمیم جاری رکھیں",
    "کلاسز پر کوئی پابندی نہیں، مثلاً Tailwind md:col-span-2۔ ایٹریبیوٹ کے نام aria-*، data-* یا کوئی محفوظ لے آؤٹ ایٹریبیوٹ ہونے چاہییں؛ onclick جیسے ایونٹ ہینڈلر مسترد ہوتے ہیں۔"];

export const FORMS_LIST_I18N = {
    Back: "پیچھے",
    Content: "مواد",
    Forms: "فارمز",
    "Manage the forms embedded across the site and their submissions.":
      "سائٹ بھر میں شامل کیے گئے فارمز اور ان کی جمع کرائی گئی اندراجات کا نظم کریں۔",
    "New form": "نیا فارم",
    "No forms yet.": "ابھی تک کوئی فارم نہیں ہے۔",
    "Create your first form to start collecting submissions.":
      "اندراجات جمع کرنا شروع کرنے کے لیے اپنا پہلا فارم بنائیں۔",
    Slug: "سلگ",
    Fields: "فیلڈز",
    Notify: "مطلع کریں",
    off: "بند",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "جوابات کہاں جاتے ہیں",
    "فارم فراہم کنندگان لوڈ ہو رہے ہیں…",
    "جوابات اس سائٹ کے ان باکس میں محفوظ ہوتے ہیں۔",
    "جوابات کو آپ کے فارم کے خانوں کے مطابق جانچا جاتا ہے۔",
    "اسپیم سے تحفظ آن ہے۔",
    "بوٹس اور بار بار بھیجنے کو روکا جاتا ہے۔ بطور ڈیفالٹ کوئی وزیٹر ایک فارم کو ایک منٹ میں زیادہ سے زیادہ 5 بار اور کھولنے کے کم از کم 1 سیکنڈ بعد بھیج سکتا ہے۔",
    "برآمد کیے گئے صفحات کم محفوظ ہو سکتے ہیں۔ اگر آپ اپنا ایمبیڈ کوڈ لکھتے ہیں تو کاپی شدہ HTML کے پوشیدہ خانے برقرار رکھیں۔",
    "اسے تبدیل کرنے پر آپ کے خانے اور پچھلے جوابات برقرار رہتے ہیں۔ پھر یہ فارم دکھانے والا ہر صفحہ دوبارہ شائع کریں۔",
    "یہ فارم جوابات نہیں لے سکتا کیونکہ اس کا فارم فراہم کنندہ بند ہے یا ناکام ہو رہا ہے۔ پلگ انز میں اس کا پلگ ان فعال کریں یا کوئی دوسرا فارم فراہم کنندہ منتخب کریں۔ آپ کا محفوظ شدہ انتخاب برقرار رہتا ہے اور دیگر تبدیلیاں اب بھی محفوظ ہوتی ہیں۔",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "اندراجات پر واپس جائیں",
    "Submitted at": "جمع کرانے کا وقت",
    "Schema hash": "اسکیما ہیش",
    "Technical details": "تکنیکی تفصیلات",
    "Source IP": "ماخذ IP",
    "Delete submission": "اندراج حذف کریں",
    "Confirm delete": "حذف کرنے کی تصدیق کریں",
    "Delete permanently?": "مستقل طور پر حذف کریں؟",
    "This cannot be undone.": "اسے واپس نہیں لایا جا سکتا۔",
    "It will disappear from this list. You can restore it from the Trash.": "یہ اس فہرست سے غائب ہو جائے گا۔ آپ اسے ردی کی ٹوکری سے بحال کر سکتے ہیں۔",
    View: "دیکھیں",
    "Load more": "مزید لوڈ کریں",
    "Loading…": "لوڈ ہو رہا ہے…",
    "No submissions yet.": "ابھی تک کوئی اندراج نہیں ہے۔",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "ur": FIELD_SETTINGS_TRANSLATIONS } })["ur"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "ur": FORMS_LEAVE_GUARD_TRANSLATIONS } })["ur"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "ur": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["ur"],
};
