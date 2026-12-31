
export const COLLECTIONS_LIST_I18N = {
    Content: "Вміст",
    Collections: "Колекції",
    "Content types you define, each with its own set of entries.":
      "Типи контенту, які ви визначаєте, кожен зі своїм набором записів.",
    "New content type": "Новий тип контенту",
    Key: "Ключ",
    Fields: "Поля",
    "Queryable fields": "Поля для запитів",
    Entries: "Записи",
    "Manage entries": "Керувати записами",
    "No Collections yet.": "Поки що немає колекцій.",
    "Create your first content type to start adding entries.":
      "Створіть свій перший тип контенту, щоб почати додавати записи.",
    Deprecate: "Позначити як застаріле",
    Delete: "Видалити назавжди",
    Reactivate: "Відновити",
    "Deprecate content type": "Позначити тип вмісту як застарілий",
    "Delete content type": "Назавжди видалити тип вмісту",
    "Actions for content type \"{label}\"": "Дії для типу контенту \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Поле",
    Required: "Обов'язкове",
    "Use for filtering and sorting": "Використовувати для фільтрування й сортування",
    "Remove field": "Видалити поле",
    "Add field": "Додати поле",
    "Create content type": "Створити тип контенту",
    "Edit fields —": "Редагувати поля —",
    "Save fields": "Зберегти поля",
    "Edit fields": "Редагувати поля",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Усі записи \"{label}\" у цій колекції.",
    "New entry": "Новий запис",
    "No entries yet in {label}.": "У {label} поки немає записів.",
    "Edit {label} entry": "Редагувати запис {label}",
    "New {label} entry": "Новий запис {label}",
    "Update this entry's title, fields, and body.": "Оновіть заголовок, поля та вміст цього запису.",
    "Entry title": "Заголовок запису",
    Publish: "Опублікувати",
    Unpublish: "Скасувати публікацію",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "не вдалося завантажити записи",
    "failed to load content types": "не вдалося завантажити типи контенту",
    "failed to load entry": "не вдалося завантажити запис",
    "save failed": "не вдалося зберегти",
    "Fix the invalid JSON before saving.": "Виправте недійсний JSON перед збереженням.",
    "Failed to create content type": "Не вдалося створити тип контенту",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "Ключ має починатися з малої літери та містити лише малі літери, цифри й символи підкреслення (не більше 64 символів).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Назва поля має починатися з малої літери та містити лише малі літери, цифри й символи підкреслення.",
    "Label is required.": "Потрібно вказати мітку.",
    "At least one field is required.": "Потрібне щонайменше одне поле.",
    "Failed to update fields": "Не вдалося оновити поля",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Вбудовування", "Copy embed code": "Скопіювати код вставки", Copied: "Скопійовано" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Завантаження записів…", 'Unknown content type "{contentTypeKey}".': 'Невідомий тип вмісту «{contentTypeKey}».', "Entry slug": "Slug запису", "Loading entry…": "Завантаження запису…", "Entry not found.": "Запис не знайдено.", Formatting: "Форматування", "Choose only the fields you need to filter or sort by.": "Вибирайте лише поля, потрібні для фільтрування або сортування.", "e.g. {example}": "наприклад, {example}", "e.g. Recipe": "наприклад, Рецепт", "Remove this field from the new content type": "Видалити це поле з нового типу вмісту", "Remove this field from this content type": "Видалити це поле з цього типу вмісту", "Loading content types…": "Завантаження типів вмісту…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
