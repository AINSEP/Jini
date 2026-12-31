import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Атрибут", "e.g. Enter your work email": "например, Введите рабочий адрес эл. почты", "Existing fields cannot be removed once created": "Существующие поля нельзя удалить после создания", "Loading submission…": "Загрузка отправки…", "Loading submissions…": "Загрузка отправок…", "Form sections": "Разделы формы", "Loading form…": "Загрузка формы…", "Loading forms…": "Загрузка форм…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Неизвестное поле",

    "Created / Updated": "Создано / Обновлено",
    "Created {created} · Updated {updated}": "Создано {created} · Обновлено {updated}",
    "Created {date}": "Создано {date}",
    "Updated {date}": "Обновлено {date}",
    "Builder": "Конструктор",
    "HTML": "HTML",
    "Form authoring mode": "Режим редактирования формы",
    "Form HTML": "HTML формы",
    "Copy HTML embed": "Копировать HTML для вставки",
    "Copied!": "Скопировано!",
    "Could not copy embed": "Не удалось скопировать код вставки",
    "Send": "Отправить",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Эта форма изменилась с тех пор, как вы её открыли. Перезагрузите её, чтобы увидеть последнюю версию.",
    "Reload form": "Перезагрузить форму",
    "Reloading discards your unsaved changes.": "При перезагрузке несохранённые изменения будут потеряны.",
    "Create form": "Создать форму",
    Form: "Форма",
    "Configure a new form's fields.": "Настройте поля для новой формы.",
    "Configure this form's fields, or review its submissions.": "Настройте поля этой формы или просмотрите её отправки.",
    Submissions: "Отправки",
    "Back to forms": "Назад к формам",
    "Actions for form \"{name}\"": "Действия для формы \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Переместить в корзину?",
    "Move to trash": "Переместить в корзину",
    Move: "Переместить",
    "to trash? It will disappear from the site and from this list.": "в корзину? Она исчезнет с сайта и из этого списка.",
    "Field attributes —": "Атрибуты поля —",
    "CSS classes": "Классы CSS",
    "HTML attributes": "Атрибуты HTML",
    Value: "Значение",
    Remove: "Удалить",
    "Add attribute": "Добавить атрибут",
    ID: "ID",
    Type: "Тип",
    Req: "Обяз.",
    "Max length": "Макс. длина",
    "Add field": "Добавить поле",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Короткий текст", "Абзац", "Эл. почта", "Телефон", "Адрес сайта", "Число", "Ползунок", "Дата", "Время", "Дата и время",
    "Раскрывающийся список", "Список с множественным выбором", "Переключатели", "Флажок", "Флажки", "Тумблер", "Загрузка файла", "Скрытое значение",
    "Текст", "Выбор", "Числа и даты", "Другое",
    "Настройки поля —", "Настройки поля «{name}»", "CSS-классы и HTML-атрибуты", "Обязательное", "Настройки", "Подсказка в поле",
    "Текст справки", "Показывается под полем и читается экранными дикторами.", "Варианты",
    "Подпись видят посетители. Значение сохраняется в отправке; оно повторяет подпись, пока вы его не измените.",
    "Подпись варианта {n}", "Значение варианта {n}", "Вариант {n} выбран по умолчанию", "Переместить вариант {n} вверх", "Переместить вариант {n} вниз", "Удалить вариант {n}", "Добавить вариант",
    "По умолчанию", "Отмечен по умолчанию", "Нет", "Длина", "Минимальная длина", "Мин.", "Макс.", "Шаблон",
    "Необязательно. Весь ответ должен совпадать, напр. [0-9]+ только для цифр. Группы, | и более одного повторения не поддерживаются.",
    "Диапазон", "Шаг", "Файлы", "Не отмечайте ничего, чтобы принимать все безопасные типы: изображения, видео и PDF.", "Изображения", "Видео", "PDF", "Макс. размер (МБ)",
    "Длина должна быть целым числом.", "Минимум не должен превышать максимум.", "Этот шаблон не поддерживается.", "Введите числа для мин., макс. и шага.",
    "Шаг должен быть больше 0.", "Добавьте хотя бы один вариант.", "Каждому варианту нужны подпись и уникальное значение.", "Значение по умолчанию должно быть числом.", "Макс. размер — 10 МБ.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Отменить несохранённые изменения?", "Изменения в этой форме не сохранены.", "Отменить изменения", "Продолжить редактирование",
    "Классы не ограничены, например Tailwind md:col-span-2. Имена атрибутов должны быть aria-*, data-* или безопасным атрибутом макета; обработчики событий вроде onclick отклоняются."];

export const FORMS_LIST_I18N = {
    Back: "Назад",
    Content: "Контент",
    Forms: "Формы",
    "Manage the forms embedded across the site and their submissions.":
      "Управляйте формами, встроенными на сайте, и их отправками.",
    "New form": "Новая форма",
    "No forms yet.": "Пока нет форм.",
    "Create your first form to start collecting submissions.": "Создайте свою первую форму, чтобы начать собирать отправки.",
    Slug: "Ярлык",
    Fields: "Поля",
    Notify: "Уведомлять",
    off: "выкл.",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Куда поступают ответы",
    "Загрузка поставщиков форм…",
    "Ответы сохраняются во входящих этого сайта.",
    "Ответы проверяются по полям вашей формы.",
    "Защита от спама включена.",
    "Боты и повторные отправки блокируются. По умолчанию посетитель может отправить форму до 5 раз в минуту и не раньше чем через 1 секунду после открытия.",
    "Экспортированные страницы могут быть защищены слабее. Если вы пишете собственный код встраивания, сохраните скрытые поля из скопированного HTML.",
    "Если это изменить, поля и прежние ответы сохранятся. Затем заново опубликуйте все страницы с этой формой.",
    "Эта форма не может принимать ответы, потому что её поставщик форм отключён или не работает. Включите его плагин в разделе «Плагины» или выберите другого поставщика. Сохранённый выбор останется, а другие изменения по-прежнему сохраняются.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Назад к отправкам",
    "Submitted at": "Отправлено",
    "Schema hash": "Хеш схемы",
    "Technical details": "Технические сведения",
    "Source IP": "IP источника",
    "Delete submission": "Удалить отправку",
    "Confirm delete": "Подтвердить удаление",
    "Delete permanently?": "Удалить навсегда?",
    "This cannot be undone.": "Это действие нельзя отменить.",
    "It will disappear from this list. You can restore it from the Trash.": "Она исчезнет из этого списка. Вы можете восстановить её из Корзины.",
    View: "Просмотр",
    "Load more": "Загрузить ещё",
    "Loading…": "Загрузка…",
    "No submissions yet.": "Пока нет отправок.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "ru": FIELD_SETTINGS_TRANSLATIONS } })["ru"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "ru": FORMS_LEAVE_GUARD_TRANSLATIONS } })["ru"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "ru": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["ru"],
};
