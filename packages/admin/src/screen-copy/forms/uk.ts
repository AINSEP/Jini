import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Атрибут", "e.g. Enter your work email": "наприклад, Введіть робочу електронну пошту", "Existing fields cannot be removed once created": "Наявні поля не можна видалити після створення", "Loading submission…": "Завантаження подання…", "Loading submissions…": "Завантаження подань…", "Form sections": "Розділи форми", "Loading form…": "Завантаження форми…", "Loading forms…": "Завантаження форм…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Невідоме поле",

    "Created / Updated": "Створено / Оновлено",
    "Created {created} · Updated {updated}": "Створено {created} · Оновлено {updated}",
    "Created {date}": "Створено {date}",
    "Updated {date}": "Оновлено {date}",
    "Builder": "Конструктор",
    "HTML": "HTML",
    "Form authoring mode": "Режим редагування форми",
    "Form HTML": "HTML форми",
    "Copy HTML embed": "Копіювати HTML для вставлення",
    "Copied!": "Скопійовано!",
    "Could not copy embed": "Не вдалося скопіювати код вставлення",
    "Send": "Надіслати",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Ця форма змінилася відтоді, як ви її відкрили. Перезавантажте її, щоб побачити останню версію.",
    "Reload form": "Перезавантажити форму",
    "Reloading discards your unsaved changes.": "Перезавантаження скасує ваші незбережені зміни.",
    "Create form": "Створити форму",
    Form: "Форма",
    "Configure a new form's fields.": "Налаштуйте поля для нової форми.",
    "Configure this form's fields, or review its submissions.": "Налаштуйте поля цієї форми або перегляньте її надсилання.",
    Submissions: "Надсилання",
    "Back to forms": "Назад до форм",
    "Actions for form \"{name}\"": "Дії для форми \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Перемістити в кошик?",
    "Move to trash": "Перемістити в кошик",
    Move: "Перемістити",
    "to trash? It will disappear from the site and from this list.": "в кошик? Вона зникне з сайту та з цього списку.",
    "Field attributes —": "Атрибути поля —",
    "CSS classes": "Класи CSS",
    "HTML attributes": "Атрибути HTML",
    Value: "Значення",
    Remove: "Видалити",
    "Add attribute": "Додати атрибут",
    ID: "ID",
    Type: "Тип",
    Req: "Обов.",
    "Max length": "Макс. довжина",
    "Add field": "Додати поле",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Короткий текст", "Абзац", "Ел. пошта", "Телефон", "Адреса сайту", "Число", "Повзунок", "Дата", "Час", "Дата й час",
    "Спадний список", "Список із множинним вибором", "Перемикачі", "Прапорець", "Прапорці", "Тумблер", "Завантаження файлу", "Приховане значення",
    "Текст", "Вибір", "Числа й дати", "Інше",
    "Налаштування поля —", "Налаштування поля «{name}»", "CSS-класи та HTML-атрибути", "Обов’язкове", "Налаштування", "Підказка в полі",
    "Текст довідки", "Показується під полем і зачитується екранними читачами.", "Варіанти",
    "Підпис бачать відвідувачі. Значення зберігається у відправленні; воно повторює підпис, доки ви його не зміните.",
    "Підпис варіанта {n}", "Значення варіанта {n}", "Варіант {n} вибрано за замовчуванням", "Перемістити варіант {n} вгору", "Перемістити варіант {n} вниз", "Видалити варіант {n}", "Додати варіант",
    "За замовчуванням", "Позначено за замовчуванням", "Немає", "Довжина", "Мінімальна довжина", "Мін.", "Макс.", "Шаблон",
    "Необов’язково. Уся відповідь має збігатися, напр. [0-9]+ лише для цифр. Групи, | і більше ніж одне повторення не підтримуються.",
    "Діапазон", "Крок", "Файли", "Не позначайте нічого, щоб приймати всі безпечні типи: зображення, відео та PDF.", "Зображення", "Відео", "PDF", "Макс. розмір (МБ)",
    "Довжина має бути цілим числом.", "Мінімум не може перевищувати максимум.", "Цей шаблон не підтримується.", "Введіть числа для мін., макс. і кроку.",
    "Крок має бути більшим за 0.", "Додайте принаймні один варіант.", "Кожному варіанту потрібні підпис і унікальне значення.", "Значення за замовчуванням має бути числом.", "Макс. розмір — 10 МБ.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Скасувати незбережені зміни?", "Зміни в цій формі не збережено.", "Скасувати зміни", "Продовжити редагування",
    "Класи не обмежені, наприклад Tailwind md:col-span-2. Імена атрибутів мають бути aria-*, data-* або безпечним атрибутом макета; обробники подій на кшталт onclick відхиляються."];

export const FORMS_LIST_I18N = {
    Back: "Назад",
    Content: "Вміст",
    Forms: "Форми",
    "Manage the forms embedded across the site and their submissions.":
      "Керуйте формами, вбудованими на сайті, та їхніми надсиланнями.",
    "New form": "Нова форма",
    "No forms yet.": "Поки немає форм.",
    "Create your first form to start collecting submissions.": "Створіть свою першу форму, щоб почати збирати надсилання.",
    Slug: "Ярлик",
    Fields: "Поля",
    Notify: "Сповіщати",
    off: "вимк.",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Куди надходять відповіді",
    "Завантаження постачальників форм…",
    "Відповіді зберігаються у вхідних цього сайту.",
    "Відповіді перевіряються за полями вашої форми.",
    "Захист від спаму ввімкнено.",
    "Боти та повторні надсилання блокуються. Типово відвідувач може надіслати форму до 5 разів на хвилину і не раніше ніж через 1 секунду після відкриття.",
    "Експортовані сторінки можуть бути захищені слабше. Якщо ви пишете власний код вбудовування, збережіть приховані поля зі скопійованого HTML.",
    "Якщо це змінити, поля та попередні відповіді збережуться. Потім повторно опублікуйте всі сторінки з цією формою.",
    "Ця форма не може збирати відповіді, бо її постачальника форм вимкнено або він не працює. Увімкніть його плагін у розділі «Плагіни» або виберіть іншого постачальника. Збережений вибір лишається, а інші зміни й далі зберігаються.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Назад до надсилань",
    "Submitted at": "Надіслано",
    "Schema hash": "Хеш схеми",
    "Technical details": "Технічні подробиці",
    "Source IP": "IP джерела",
    "Delete submission": "Видалити надсилання",
    "Confirm delete": "Підтвердити видалення",
    "Delete permanently?": "Видалити назавжди?",
    "This cannot be undone.": "Цю дію не можна скасувати.",
    "It will disappear from this list. You can restore it from the Trash.": "Вона зникне з цього списку. Ви можете відновити її з Кошика.",
    View: "Переглянути",
    "Load more": "Завантажити ще",
    "Loading…": "Завантаження…",
    "No submissions yet.": "Поки немає надсилань.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "uk": FIELD_SETTINGS_TRANSLATIONS } })["uk"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "uk": FORMS_LEAVE_GUARD_TRANSLATIONS } })["uk"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "uk": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["uk"],
};
