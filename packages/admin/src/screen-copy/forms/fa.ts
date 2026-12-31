import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "ویژگی", "e.g. Enter your work email": "مثلاً ایمیل کاری خود را وارد کنید", "Existing fields cannot be removed once created": "فیلدهای موجود پس از ایجاد قابل حذف نیستند", "Loading submission…": "در حال بارگیری ارسال…", "Loading submissions…": "در حال بارگیری ارسال‌ها…", "Form sections": "بخش‌های فرم", "Loading form…": "در حال بارگیری فرم…", "Loading forms…": "در حال بارگیری فرم‌ها…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "فیلد ناشناخته",

    "Created / Updated": "ایجاد / به‌روزرسانی",
    "Created {created} · Updated {updated}": "ایجاد {created} · به‌روزرسانی {updated}",
    "Created {date}": "ایجاد {date}",
    "Updated {date}": "به‌روزرسانی {date}",
    "Builder": "فرم‌ساز",
    "HTML": "HTML",
    "Form authoring mode": "حالت ویرایش فرم",
    "Form HTML": "HTML فرم",
    "Copy HTML embed": "کپی کد جاسازی HTML",
    "Copied!": "کپی شد!",
    "Could not copy embed": "کد جاسازی کپی نشد",
    "Send": "ارسال",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "این فرم از زمانی که آن را باز کردید تغییر کرده است. برای دیدن آخرین نسخه، آن را دوباره بارگیری کنید.",
    "Reload form": "بارگیری دوباره فرم",
    "Reloading discards your unsaved changes.": "بارگیری دوباره، تغییرات ذخیره‌نشده شما را حذف می‌کند.",
    "Create form": "ایجاد فرم",
    Form: "فرم",
    "Configure a new form's fields.": "فیلدها فرم جدید را پیکربندی کنید.",
    "Configure this form's fields, or review its submissions.": "فیلدها این فرم را پیکربندی کنید یا ارسال‌های آن را بررسی کنید.",
    Submissions: "ارسال‌ها",
    "Back to forms": "بازگشت به فرم‌ها",
    "Actions for form \"{name}\"": "عملیات مربوط به فرم \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "به زباله‌دان منتقل شود؟",
    "Move to trash": "انتقال به زباله‌دان",
    Move: "آیا می‌خواهید",
    "to trash? It will disappear from the site and from this list.": "را به زباله‌دان منتقل کنید؟ از سایت و از این فهرست ناپدید خواهد شد.",
    "Field attributes —": "ویژگی‌های فیلد —",
    "CSS classes": "کلاس‌های CSS",
    "HTML attributes": "ویژگی‌های HTML",
    Value: "مقدار",
    Remove: "حذف",
    "Add attribute": "افزودن ویژگی",
    ID: "شناسه",
    Type: "نوع",
    Req: "اجباری",
    "Max length": "حداکثر طول",
    "Add field": "افزودن فیلد",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "متن کوتاه", "پاراگراف", "ایمیل", "تلفن", "نشانی وب‌سایت", "عدد", "لغزنده", "تاریخ", "زمان", "تاریخ و زمان",
    "فهرست کشویی", "فهرست چندانتخابی", "دکمه‌های رادیویی", "چک‌باکس", "چک‌باکس‌ها", "کلید روشن/خاموش", "بارگذاری فایل", "مقدار پنهان",
    "متن", "انتخاب‌ها", "اعداد و تاریخ‌ها", "سایر",
    "تنظیمات فیلد —", "تنظیمات فیلد «{name}»", "کلاس‌های CSS و ویژگی‌های HTML", "الزامی", "تنظیمات", "متن راهنما در فیلد",
    "متن راهنما", "زیر فیلد نمایش داده می‌شود و صفحه‌خوان‌ها آن را می‌خوانند.", "گزینه‌ها",
    "برچسب چیزی است که بازدیدکنندگان می‌بینند. مقدار چیزی است که در ارسال ذخیره می‌شود و تا وقتی ویرایشش نکنید از برچسب پیروی می‌کند.",
    "برچسب گزینهٔ {n}", "مقدار گزینهٔ {n}", "گزینهٔ {n} به‌طور پیش‌فرض انتخاب شده", "انتقال گزینهٔ {n} به بالا", "انتقال گزینهٔ {n} به پایین", "حذف گزینهٔ {n}", "افزودن گزینه",
    "پیش‌فرض", "به‌طور پیش‌فرض علامت‌خورده", "هیچ", "طول", "حداقل طول", "حداقل", "حداکثر", "الگو",
    "اختیاری. کل پاسخ باید مطابقت داشته باشد، مثلاً [0-9]+ فقط برای ارقام. گروه‌ها، | و بیش از یک تکرار پشتیبانی نمی‌شوند.",
    "بازه", "گام", "فایل‌ها", "برای پذیرش همهٔ انواع امن، هیچ‌کدام را علامت نزنید: تصویر، ویدیو و PDF.", "تصاویر", "ویدیوها", "PDF", "حداکثر اندازه (مگابایت)",
    "طول باید عدد صحیح باشد.", "حداقل نباید از حداکثر بیشتر باشد.", "این الگو پشتیبانی نمی‌شود.", "برای حداقل، حداکثر و گام عدد وارد کنید.",
    "گام باید بزرگ‌تر از ۰ باشد.", "دست‌کم یک گزینه اضافه کنید.", "هر گزینه به یک برچسب و یک مقدار یکتا نیاز دارد.", "مقدار پیش‌فرض باید عدد باشد.", "حداکثر اندازه ۱۰ مگابایت است.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["تغییرات ذخیره‌نشده کنار گذاشته شوند؟", "تغییرات این فرم ذخیره نشده‌اند.", "کنار گذاشتن تغییرات", "ادامهٔ ویرایش",
    "کلاس‌ها محدودیتی ندارند، مثلاً Tailwind md:col-span-2. نام ویژگی‌ها باید aria-*، data-* یا یک ویژگی چیدمان امن باشد؛ گرداننده‌های رویداد مانند onclick رد می‌شوند."];

export const FORMS_LIST_I18N = {
    Back: "بازگشت",
    Content: "محتوا",
    Forms: "فرم‌ها",
    "Manage the forms embedded across the site and their submissions.":
      "فرم‌های جاسازی‌شده در سراسر سایت و ارسال‌های آن‌ها را مدیریت کنید.",
    "New form": "فرم جدید",
    "No forms yet.": "هنوز فرمی وجود ندارد.",
    "Create your first form to start collecting submissions.": "اولین فرم خود را بسازید تا جمع‌آوری ارسال‌ها را شروع کنید.",
    Slug: "نامک",
    Fields: "فیلدها",
    Notify: "اطلاع‌رسانی",
    off: "غیرفعال",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "پاسخ‌ها کجا می‌روند",
    "در حال بارگیری ارائه‌دهندگان فرم…",
    "پاسخ‌ها در صندوق ورودی همین سایت ذخیره می‌شوند.",
    "پاسخ‌ها با فیلدهای فرم شما بررسی می‌شوند.",
    "محافظت در برابر هرزنامه روشن است.",
    "ربات‌ها و ارسال‌های تکراری مسدود می‌شوند. به‌طور پیش‌فرض هر بازدیدکننده می‌تواند یک فرم را حداکثر ۵ بار در دقیقه و دست‌کم ۱ ثانیه پس از باز کردن آن ارسال کند.",
    "صفحه‌هایی که برون‌بری می‌کنید ممکن است محافظت کمتری داشته باشند. اگر کد جاسازی خودتان را می‌نویسید، فیلدهای پنهان HTML کپی‌شده را نگه دارید.",
    "اگر این را تغییر دهید، فیلدها و پاسخ‌های قبلی حفظ می‌شوند. سپس همهٔ صفحه‌هایی را که این فرم را نشان می‌دهند دوباره منتشر کنید.",
    "این فرم نمی‌تواند پاسخ دریافت کند چون ارائه‌دهندهٔ فرم آن خاموش است یا خطا دارد. افزونهٔ آن را در افزونه‌ها فعال کنید یا ارائه‌دهندهٔ دیگری انتخاب کنید. انتخاب ذخیره‌شدهٔ شما حفظ می‌شود و تغییرات دیگر همچنان ذخیره می‌شوند.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "بازگشت به ارسال‌ها",
    "Submitted at": "زمان ارسال",
    "Schema hash": "هش طرح‌واره",
    "Technical details": "جزئیات فنی",
    "Source IP": "IP مبدأ",
    "Delete submission": "حذف ارسال",
    "Confirm delete": "تأیید حذف",
    "Delete permanently?": "حذف دائمی؟",
    "This cannot be undone.": "این کار قابل بازگشت نیست.",
    "It will disappear from this list. You can restore it from the Trash.": "از این فهرست ناپدید خواهد شد. می‌توانید آن را از سطل زباله بازیابی کنید.",
    View: "نمایش",
    "Load more": "بارگذاری بیشتر",
    "Loading…": "در حال بارگذاری…",
    "No submissions yet.": "هنوز ارسالی وجود ندارد.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "fa": FIELD_SETTINGS_TRANSLATIONS } })["fa"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "fa": FORMS_LEAVE_GUARD_TRANSLATIONS } })["fa"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "fa": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["fa"],
};
