
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Таксономий пока нет",
    "Copy HTML embed": "Копировать HTML для вставки",
    "Copied!": "Скопировано!",
    "Could not copy embed": "Не удалось скопировать код вставки",
    Content: "Контент",
    "Categories & Tags": "Категории и теги",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Организуйте контент с помощью таксономий и терминов — категорий, тегов и любой настраиваемой иерархии, которую вы определите.",
    "New taxonomy": "Новая таксономия",
    "+ Add term": "+ Добавить термин",
    "New term in {name}": "Новый термин в {name}",
    "Term name": "Название термина",
    "(top level)": "(верхний уровень)",
    "Add term": "Добавить термин",
    Hierarchical: "Иерархическая",
    "Create taxonomy": "Создать таксономию",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Объединить с другим термином",
    "Choose a term…": "Выберите термин…",
    "Planning…": "Планирование…",
    "Plan merge": "Спланировать объединение",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Это переместит {count} пересекающихся назначений контента в целевой термин и объединит",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "с ним. Подтверждение выдаёт одноразовый токен выполнения — пока ничего не объединено.",
    "Confirming…": "Подтверждение…",
    "Confirm merge": "Подтвердить объединение",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Подтверждено. Выполнение немедленно объединит термины — это действие нельзя отменить.",
    "Merging…": "Объединение…",
    "Execute merge": "Выполнить объединение",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Родительский",
    Version: "Версия",
    Rename: "Переименовать",
    "Delete term": "Удалить термин",
    "Delete taxonomy": "Удалить таксономию",
    "Move to trash?": "Переместить в корзину?",
    "Move to trash": "Переместить в корзину",
    'Move "{name}" to trash?': "Переместить \"{name}\" в корзину?",
    'Move "{name}" and its terms to trash?': "Переместить \"{name}\" и его термины в корзину?",
    "No terms yet.": "Пока нет терминов.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Название обязательно.",
    "Failed to create taxonomy": "Не удалось создать таксономию",
    "Failed to create term": "Не удалось создать термин",
    "Renamed.": "Переименовано.",
    "Failed to rename term": "Не удалось переименовать термин",
    "failed to load taxonomies": "не удалось загрузить таксономии",
    "Failed to delete term": "Не удалось удалить термин",
    "Failed to delete taxonomy": "Не удалось удалить таксономию",
    "Failed to plan the merge": "Не удалось спланировать объединение",
    "Failed to confirm the merge": "Не удалось подтвердить объединение",
    "Failed to execute the merge": "Не удалось выполнить объединение",
    "Actions for taxonomy \"{name}\"": "Действия для таксономии \"{name}\"",
    "Actions for term \"{name}\"": "Действия для термина \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Показать ещё", "Show less": "Свернуть", "Search terms": "Поиск терминов" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Введите название и нажмите Enter" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Отметьте подходящие категории и теги, затем сохраните.", "Save categories & tags": "Сохранить категории и теги", "Categories & tags saved.": "Категории и теги сохранены.", "Failed to save categories & tags": "Не удалось сохранить категории и теги", "Loading categories & tags…": "Загрузка категорий и тегов…", "Failed to load categories & tags": "Не удалось загрузить категории и теги" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
