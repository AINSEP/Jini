
export const MENUS_LIST_I18N = {
    "Loading menus…": "Завантаження меню…",
    "Build navigation menus for your theme's header and footer.":
      "Створюйте навігаційні меню для шапки та підвалу вашої теми.",
    Content: "Вміст",
    Menus: "Меню",
    "Add New": "Додати",
    "No menus yet.": "Поки немає меню.",
    "Create your first menu to get started.": "Створіть своє перше меню, щоб почати.",
    Actions: "Дії",
    "Move to trash?": "Перемістити в кошик?",
    "Move to trash": "Перемістити в кошик",
    'Move "{title}" to trash?': "Перемістити \"{title}\" в кошик?",
    "This item changed since you loaded it. Reload and try again.": "Цей елемент змінився після завантаження. Оновіть сторінку та спробуйте ще раз.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Завантаження меню…",
    "Menu slug": "Ідентифікатор меню в URL",
    Back: "Назад",
    "New menu": "Нове меню",
    "Edit menu": "Редагувати меню",
    "Build this menu's items and where each one links to.":
      "Створіть пункти цього меню та вкажіть, куди веде кожен з них.",
    "Menu title": "Назва меню",
    URL: "URL",
    Route: "Маршрут",
    Entry: "Запис",
    Term: "Термін",
    "+ child": "+ вкладений",
    "+ Add item": "+ Додати пункт",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Це меню змінилося, поки ви його редагували. Ваші зміни досі тут. Скопіюйте їх перед перезавантаженням.",
    "This menu is no longer available. Copy your edits before leaving.": "Це меню більше недоступне. Скопіюйте свої зміни, перш ніж вийти.",
    "failed to load menu": "не вдалося завантажити меню",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Вилучити «{label}»? Також буде вилучено вкладених пунктів: {count}.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Вилучити «{label}»? Також буде вилучено вкладених пунктів: {count}.",
    "this item": "цей пункт",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Назва маршруту",
    "route name": "назва маршруту",
    "Entry ID": "ID запису",
    "entry id": "id запису",
    "Term ID": "ID терміна",
    "term id": "id терміна",
    "Taxonomy": "Таксономія",
    "taxonomy": "таксономія",
    "Item label": "Підпис пункту",
    "Link type": "Тип посилання",
    "Move up": "Перемістити вгору",
    "Move item up": "Перемістити пункт вгору",
    "Move down": "Перемістити вниз",
    "Move item down": "Перемістити пункт вниз",
    "Add child item": "Додати дочірній пункт",
    "Remove item": "Видалити пункт",
    "Choose a parent": "Виберіть батьківський пункт",
    "Move to parent": "Перемістити під батьківський",
    "Move to top level": "Перемістити на верхній рівень",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Копіювати HTML для вставлення",
    Options: "Параметри",
    HTML: "HTML",
    "Menu HTML": "HTML меню",
    "Menu editor mode": "Режим редактора меню",
    "Copied!": "Скопійовано!",
    "Could not copy embed": "Не вдалося скопіювати код вставлення",
    Advanced: "Додатково",
    "CSS class": "CSS-клас",
    Icon: "Значок",
    Description: "Опис",
    "Link rel": "Атрибут rel посилання",
    "Open in new tab": "Відкривати в новій вкладці",
  };

export const PAGE_LINK_COPY = ["Сторінка","Виберіть сторінку…","Сторінка не опублікована"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
