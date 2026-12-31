
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Таксономій ще немає",
    "Copy HTML embed": "Копіювати HTML для вставлення",
    "Copied!": "Скопійовано!",
    "Could not copy embed": "Не вдалося скопіювати код вставлення",
    Content: "Вміст",
    "Categories & Tags": "Категорії та теги",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Організовуйте контент за допомогою таксономій і термінів — категорій, тегів і будь-якої власної ієрархії, яку ви визначите.",
    "New taxonomy": "Нова таксономія",
    "+ Add term": "+ Додати термін",
    "New term in {name}": "Новий термін у {name}",
    "Term name": "Назва терміна",
    "(top level)": "(верхній рівень)",
    "Add term": "Додати термін",
    Hierarchical: "Ієрархічна",
    "Create taxonomy": "Створити таксономію",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Об'єднати з іншим терміном",
    "Choose a term…": "Виберіть термін…",
    "Planning…": "Планування…",
    "Plan merge": "Спланувати об'єднання",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Це перемістить {count} перекривних призначень контенту до цільового терміна та об'єднає",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "з ним. Підтвердження видасть одноразовий токен виконання — поки нічого не об'єднано.",
    "Confirming…": "Підтвердження…",
    "Confirm merge": "Підтвердити об'єднання",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Підтверджено. Виконання негайно об'єднає терміни — цю дію не можна скасувати.",
    "Merging…": "Об'єднання…",
    "Execute merge": "Виконати об'єднання",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Батьківський",
    Version: "Версія",
    Rename: "Перейменувати",
    "Delete term": "Видалити термін",
    "Delete taxonomy": "Видалити таксономію",
    "Move to trash?": "Перемістити в кошик?",
    "Move to trash": "Перемістити в кошик",
    'Move "{name}" to trash?': "Перемістити \"{name}\" в кошик?",
    'Move "{name}" and its terms to trash?': "Перемістити \"{name}\" і його терміни в кошик?",
    "No terms yet.": "Поки що немає термінів.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Назва є обов'язковою.",
    "Failed to create taxonomy": "Не вдалося створити таксономію",
    "Failed to create term": "Не вдалося створити термін",
    "Renamed.": "Перейменовано.",
    "Failed to rename term": "Не вдалося перейменувати термін",
    "failed to load taxonomies": "не вдалося завантажити таксономії",
    "Failed to delete term": "Не вдалося видалити термін",
    "Failed to delete taxonomy": "Не вдалося видалити таксономію",
    "Failed to plan the merge": "Не вдалося спланувати об'єднання",
    "Failed to confirm the merge": "Не вдалося підтвердити об'єднання",
    "Failed to execute the merge": "Не вдалося виконати об'єднання",
    "Actions for taxonomy \"{name}\"": "Дії для таксономії \"{name}\"",
    "Actions for term \"{name}\"": "Дії для терміна \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Показати більше", "Show less": "Згорнути", "Search terms": "Пошук термінів" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Введіть назву й натисніть Enter" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Позначте відповідні категорії та теги, потім збережіть.", "Save categories & tags": "Зберегти категорії та теги", "Categories & tags saved.": "Категорії та теги збережено.", "Failed to save categories & tags": "Не вдалося зберегти категорії та теги", "Loading categories & tags…": "Завантаження категорій і тегів…", "Failed to load categories & tags": "Не вдалося завантажити категорії та теги" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
