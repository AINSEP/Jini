
export const COLLECTIONS_LIST_I18N = {
    Content: "Контент",
    Collections: "Коллекции",
    "Content types you define, each with its own set of entries.":
      "Определяемые вами типы контента, каждый со своим набором записей.",
    "New content type": "Новый тип контента",
    Key: "Ключ",
    Fields: "Поля",
    "Queryable fields": "Поля для запросов",
    Entries: "Записи",
    "Manage entries": "Управление записями",
    "No Collections yet.": "Пока нет коллекций.",
    "Create your first content type to start adding entries.":
      "Создайте свой первый тип контента, чтобы начать добавлять записи.",
    Deprecate: "Пометить как устаревшее",
    Delete: "Удалить навсегда",
    Reactivate: "Восстановить",
    "Deprecate content type": "Пометить тип содержимого как устаревший",
    "Delete content type": "Удалить тип содержимого навсегда",
    "Actions for content type \"{label}\"": "Действия для типа контента \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Поле",
    Required: "Обязательное",
    "Use for filtering and sorting": "Использовать для фильтрации и сортировки",
    "Remove field": "Удалить поле",
    "Add field": "Добавить поле",
    "Create content type": "Создать тип контента",
    "Edit fields —": "Редактировать поля —",
    "Save fields": "Сохранить поля",
    "Edit fields": "Редактировать поля",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Все записи \"{label}\" в этой коллекции.",
    "New entry": "Новая запись",
    "No entries yet in {label}.": "В {label} пока нет записей.",
    "Edit {label} entry": "Редактировать запись {label}",
    "New {label} entry": "Новая запись {label}",
    "Update this entry's title, fields, and body.": "Обновите заголовок, поля и содержимое этой записи.",
    "Entry title": "Заголовок записи",
    Publish: "Опубликовать",
    Unpublish: "Снять с публикации",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "не удалось загрузить записи",
    "failed to load content types": "не удалось загрузить типы контента",
    "failed to load entry": "не удалось загрузить запись",
    "save failed": "не удалось сохранить",
    "Fix the invalid JSON before saving.": "Исправьте недействительный JSON перед сохранением.",
    "Failed to create content type": "Не удалось создать тип контента",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "Ключ должен начинаться со строчной буквы и содержать только строчные буквы, цифры и символы подчёркивания (не более 64 символов).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Имя поля должно начинаться со строчной буквы и содержать только строчные буквы, цифры и символы подчёркивания.",
    "Label is required.": "Необходимо указать метку.",
    "At least one field is required.": "Требуется хотя бы одно поле.",
    "Failed to update fields": "Не удалось обновить поля",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Встраивание", "Copy embed code": "Скопировать код для вставки", Copied: "Скопировано" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Загрузка записей…", 'Unknown content type "{contentTypeKey}".': 'Неизвестный тип содержимого «{contentTypeKey}».', "Entry slug": "Slug записи", "Loading entry…": "Загрузка записи…", "Entry not found.": "Запись не найдена.", Formatting: "Форматирование", "Choose only the fields you need to filter or sort by.": "Выбирайте только поля, необходимые для фильтрации или сортировки.", "e.g. {example}": "например, {example}", "e.g. Recipe": "например, Рецепт", "Remove this field from the new content type": "Удалить это поле из нового типа содержимого", "Remove this field from this content type": "Удалить это поле из этого типа содержимого", "Loading content types…": "Загрузка типов содержимого…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
