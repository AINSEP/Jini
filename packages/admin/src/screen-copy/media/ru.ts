
export const MEDIA_ADDONS_I18N = {
    Close: "Закрыть", "Previous asset": "Предыдущий файл", "Next asset": "Следующий файл", Media: "Медиа", "Loading media…": "Загрузка медиа…", "Remote image URL": "URL удалённого изображения", "Import from URL": "Импортировать по URL", "Importing…": "Импорт…", "Imported image alt text (optional)": "Альтернативный текст импортированного изображения (необязательно)", "Could not import media.": "Не удалось импортировать медиа.",
    "Created by": "Создано пользователем", Unknown: "Неизвестно", Provider: "Провайдер", Model: "Модель", "Upload image": "Загрузить изображение", Import: "Импортировать", "Enter an https:// image URL.": "Введите URL изображения с https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Элементы, перемещённые в корзину сейчас, удаляются навсегда через {days} дней. Ранее удалённые элементы сохраняют дату, указанную в их строке.", "Kept until deleted": "Хранится до удаления", "{days} days left": "Осталось {days} дней", "Trash is empty.": "Корзина пуста.", "Media you trash appears here.": "Медиа, перемещённые в корзину, появятся здесь.", Restore: "Восстановить", "failed to restore": "не удалось восстановить", "Long image": "Длинное изображение",
    "That media item wasn't found.": "Этот медиафайл не найден.", "Extra large": "Очень большой", "Size": "Размер", "Small": "Малый", "Medium": "Средний", "Large": "Большой", "Upload video": "Загрузить видео", "Upload image or video": "Загрузить изображение или видео",
    "Video captions": "Субтитры видео", "WebVTT file": "Файл WebVTT", "No captions": "Без субтитров", "Could not load caption files.": "Не удалось загрузить файлы субтитров.", "Caption language": "Язык субтитров", "Caption label": "Название субтитров", "This file is too large to upload here. The limit is {limit} MiB.": "Этот файл слишком велик для загрузки здесь. Ограничение: {limit} МиБ.", "more media could not be loaded": "не удалось загрузить другие медиафайлы",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Удалить навсегда?",
    "Delete permanently": "Удалить навсегда",
    "Permanently delete": "Удалить навсегда",
    "This cannot be undone.": "Это действие нельзя отменить.",
    "Close editing": "Закрыть редактирование",
    "Edit metadata": "Изменить метаданные",
    Trash: "Корзина",
    Edit: "Изменить",
    Replace: "Заменить",
    Remove: "Удалить",
    "Media unavailable": "Медиафайл недоступен",
    "Broken media reference": "Неверная ссылка на медиафайл",
    "Edit this instance": "Изменить этот экземпляр",
    "Actions for \"{title}\"": "Действия для \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Редактирование",
    Title: "Заголовок",
    Alt: "Alt-текст",
    Slug: "Ярлык",
    Caption: "Подпись",
    Credit: "Источник",
    "Width (px)": "Ширина (px)",
    "Height (px)": "Высота (px)",
    "CSS class (optional)": "CSS-класс (необязательно)",
    "File URL": "URL файла",
    "Embed code": "Код для вставки",
    sha256: "sha256",
    Copied: "Скопировано",
    Copy: "Копировать",
    "Saving…": "Сохранение…",
    Save: "Сохранить",
    Cancel: "Отмена",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Выбрать {title}",
    "{count} selected": "Выбрано: {count}",
    "Move to Trash": "Переместить в корзину",
    "failed to load media": "не удалось загрузить медиафайл",
    "upload failed": "не удалось загрузить",
    "delete failed": "не удалось удалить",
    "failed to save media metadata": "не удалось сохранить метаданные медиафайла",
    "Drop the file to upload": "Отпустите файл, чтобы загрузить его",
    "This file type can't be uploaded here.": "Файлы этого типа нельзя загрузить здесь.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML-атрибуты (необязательно)",
    "Event handler attributes like '{attribute}' are not allowed.": "Атрибуты обработчиков событий, такие как '{attribute}', не разрешены.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' не может использовать значение javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' не может использовать небезопасное значение стиля.",
    "Could not parse HTML attributes near '{fragment}'.": "Не удалось разобрать HTML-атрибуты рядом с '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' не является разрешённым HTML-атрибутом.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Контент",
    "Upload and manage image and video assets used across the site.":
      "Загружайте и управляйте изображениями и видео, используемыми на всём сайте.",
    All: "Все",
    Images: "Изображения",
    Videos: "Видео",
    "External Providers": "Внешние провайдеры",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Изображений пока нет.",
    "No videos yet.": "Видео пока нет.",
    "Uploaded images appear here once you add them.": "Загруженные изображения появятся здесь.",
    "Uploaded videos appear here once you add them.": "Загруженные видео появятся здесь.",
    "Some items have no detected type and aren't shown in this tab.": "У некоторых объектов не определён тип, они не отображаются на этой вкладке.",
    "You can find them on the All tab.": "Вы можете найти их на вкладке «Все».",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Сортировать по",
    "Created (newest first)": "Дата создания (сначала новые)",
    "Alphabetical (A–Z)": "По алфавиту (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Редактировать «{title}»",
    "View \"{title}\" larger": "Увеличить «{title}»",
    "native": "исходный размер",
    "failed to read file": "не удалось прочитать файл",
    "File to upload": "Файл для загрузки",
    "Choose file": "Выбрать файл",
    "No file chosen": "Файл не выбран",
    "Alt text (optional)": "Альтернативный текст (необязательно)",
    "Uploading…": "Загрузка…",
    Upload: "Загрузить",
    "No media uploaded yet.": "Пока не загружено ни одного медиафайла.",
    "Use Upload image above to add your first file.": "Нажмите «Загрузить изображение» выше, чтобы добавить первый файл.",
    "Preview not available": "Предпросмотр недоступен",
    "Untitled asset": "Ресурс без названия",
    "Download original": "Скачать оригинал",
  };

export const copy = {
  ...MEDIA_LIBRARY_I18N,
  ...MEDIA_TOOLBAR_BASE_I18N,
  ...MEDIA_EDIT_PANEL_I18N,
  ...MEDIA_HTML_ATTRIBUTES_I18N,
  ...MEDIA_DIALOGS_BASE_I18N,
  ...MEDIA_HOOKS_I18N,
  ...MEDIA_ADDONS_I18N,
};
