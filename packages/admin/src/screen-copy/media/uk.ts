
export const MEDIA_ADDONS_I18N = {
    Close: "Закрити", "Previous asset": "Попередній файл", "Next asset": "Наступний файл", Media: "Медіа", "Loading media…": "Завантаження медіа…", "Remote image URL": "URL віддаленого зображення", "Import from URL": "Імпортувати за URL", "Importing…": "Імпортування…", "Imported image alt text (optional)": "Альтернативний текст імпортованого зображення (необов’язково)", "Could not import media.": "Не вдалося імпортувати медіа.",
    "Created by": "Створено користувачем", Unknown: "Невідомо", Provider: "Постачальник", Model: "Модель", "Upload image": "Завантажити зображення", Import: "Імпортувати", "Enter an https:// image URL.": "Введіть URL зображення з https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Елементи, переміщені до кошика зараз, видаляються назавжди через {days} днів. Раніше видалені елементи зберігають дату, зазначену в їхньому рядку.", "Kept until deleted": "Зберігається до видалення", "{days} days left": "Залишилося {days} днів", "Trash is empty.": "Кошик порожній.", "Media you trash appears here.": "Медіа, переміщені в кошик, з’являться тут.", Restore: "Відновити", "failed to restore": "не вдалося відновити", "Long image": "Довге зображення",
    "That media item wasn't found.": "Цей медіафайл не знайдено.", "Extra large": "Дуже великий", "Size": "Розмір", "Small": "Малий", "Medium": "Середній", "Large": "Великий", "Upload video": "Завантажити відео", "Upload image or video": "Завантажити зображення або відео",
    "Video captions": "Субтитри відео", "WebVTT file": "Файл WebVTT", "No captions": "Без субтитрів", "Could not load caption files.": "Не вдалося завантажити файли субтитрів.", "Caption language": "Мова субтитрів", "Caption label": "Назва субтитрів", "This file is too large to upload here. The limit is {limit} MiB.": "Цей файл завеликий, щоб завантажити його тут. Обмеження: {limit} МіБ.", "more media could not be loaded": "не вдалося завантажити інші медіафайли",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Видалити назавжди?",
    "Delete permanently": "Видалити назавжди",
    "Permanently delete": "Видалити назавжди",
    "This cannot be undone.": "Цю дію не можна скасувати.",
    "Close editing": "Закрити редагування",
    "Edit metadata": "Редагувати метадані",
    Trash: "Кошик",
    Edit: "Редагувати",
    Replace: "Замінити",
    Remove: "Вилучити",
    "Media unavailable": "Медіафайл недоступний",
    "Broken media reference": "Пошкоджене посилання на медіафайл",
    "Edit this instance": "Редагувати цей екземпляр",
    "Actions for \"{title}\"": "Дії для \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Редагування",
    Title: "Заголовок",
    Alt: "Alt-текст",
    Slug: "Ярлик",
    Caption: "Підпис",
    Credit: "Джерело",
    "Width (px)": "Ширина (px)",
    "Height (px)": "Висота (px)",
    "CSS class (optional)": "CSS-клас (необов'язково)",
    "File URL": "URL файлу",
    "Embed code": "Код для вставлення",
    sha256: "sha256",
    Copied: "Скопійовано",
    Copy: "Копіювати",
    "Saving…": "Збереження…",
    Save: "Зберегти",
    Cancel: "Скасувати",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Вибрати {title}",
    "{count} selected": "Вибрано: {count}",
    "Move to Trash": "Перемістити в кошик",
    "failed to load media": "не вдалося завантажити медіафайл",
    "upload failed": "не вдалося завантажити",
    "delete failed": "не вдалося видалити",
    "failed to save media metadata": "не вдалося зберегти метадані медіафайлу",
    "Drop the file to upload": "Відпустіть файл, щоб завантажити його",
    "This file type can't be uploaded here.": "Файли цього типу не можна завантажити сюди.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML-атрибути (необов'язково)",
    "Event handler attributes like '{attribute}' are not allowed.": "Атрибути обробників подій, такі як '{attribute}', не дозволені.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' не може використовувати значення javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' не може використовувати небезпечне значення стилю.",
    "Could not parse HTML attributes near '{fragment}'.": "Не вдалося розібрати HTML-атрибути поблизу '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' не є дозволеним HTML-атрибутом.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Вміст",
    "Upload and manage image and video assets used across the site.":
      "Завантажуйте та керуйте зображеннями й відео, які використовуються на всьому сайті.",
    All: "Усі",
    Images: "Зображення",
    Videos: "Відео",
    "External Providers": "Зовнішні провайдери",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Зображень поки немає.",
    "No videos yet.": "Відео поки немає.",
    "Uploaded images appear here once you add them.": "Завантажені зображення з'являться тут.",
    "Uploaded videos appear here once you add them.": "Завантажені відео з'являться тут.",
    "Some items have no detected type and aren't shown in this tab.": "У деяких об'єктів не визначено тип, тому вони не показані на цій вкладці.",
    "You can find them on the All tab.": "Ви можете знайти їх на вкладці «Усі».",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Сортувати за",
    "Created (newest first)": "Датою створення (спочатку нові)",
    "Alphabetical (A–Z)": "За алфавітом (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Редагувати «{title}»",
    "View \"{title}\" larger": "Збільшити «{title}»",
    "native": "початковий розмір",
    "failed to read file": "не вдалося прочитати файл",
    "File to upload": "Файл для завантаження",
    "Choose file": "Вибрати файл",
    "No file chosen": "Файл не вибрано",
    "Alt text (optional)": "Альтернативний текст (необов'язково)",
    "Uploading…": "Завантаження…",
    Upload: "Завантажити",
    "No media uploaded yet.": "Ще не завантажено жодного медіафайлу.",
    "Use Upload image above to add your first file.": "Натисніть «Завантажити зображення» вище, щоб додати перший файл.",
    "Preview not available": "Попередній перегляд недоступний",
    "Untitled asset": "Ресурс без назви",
    "Download original": "Завантажити оригінал",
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
