
export const MENUS_LIST_I18N = {
    "Loading menus…": "Загрузка меню…",
    "Build navigation menus for your theme's header and footer.":
      "Создавайте меню навигации для шапки и подвала вашей темы.",
    Content: "Контент",
    Menus: "Меню",
    "Add New": "Добавить",
    "No menus yet.": "Пока нет меню.",
    "Create your first menu to get started.": "Создайте своё первое меню, чтобы начать.",
    Actions: "Действия",
    "Move to trash?": "Переместить в корзину?",
    "Move to trash": "Переместить в корзину",
    'Move "{title}" to trash?': "Переместить \"{title}\" в корзину?",
    "This item changed since you loaded it. Reload and try again.": "Этот элемент был изменён после загрузки. Обновите страницу и попробуйте снова.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Загрузка меню…",
    "Menu slug": "Идентификатор меню в URL",
    Back: "Назад",
    "New menu": "Новое меню",
    "Edit menu": "Редактировать меню",
    "Build this menu's items and where each one links to.":
      "Создайте пункты этого меню и укажите, куда ведёт каждый из них.",
    "Menu title": "Название меню",
    URL: "URL",
    Route: "Маршрут",
    Entry: "Запись",
    Term: "Термин",
    "+ child": "+ вложенный",
    "+ Add item": "+ Добавить пункт",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Это меню изменилось, пока вы его редактировали. Ваши правки сохранены здесь. Скопируйте их перед перезагрузкой.",
    "This menu is no longer available. Copy your edits before leaving.": "Это меню больше недоступно. Скопируйте правки перед уходом.",
    "failed to load menu": "не удалось загрузить меню",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Удалить «{label}»? Также будет удалено вложенных пунктов: {count}.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Удалить «{label}»? Также будет удалено вложенных пунктов: {count}.",
    "this item": "этот пункт",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Название маршрута",
    "route name": "название маршрута",
    "Entry ID": "ID записи",
    "entry id": "id записи",
    "Term ID": "ID термина",
    "term id": "id термина",
    "Taxonomy": "Таксономия",
    "taxonomy": "таксономия",
    "Item label": "Подпись пункта",
    "Link type": "Тип ссылки",
    "Move up": "Переместить вверх",
    "Move item up": "Переместить пункт вверх",
    "Move down": "Переместить вниз",
    "Move item down": "Переместить пункт вниз",
    "Add child item": "Добавить дочерний пункт",
    "Remove item": "Удалить пункт",
    "Choose a parent": "Выберите родительский пункт",
    "Move to parent": "Переместить в родительский",
    "Move to top level": "Переместить на верхний уровень",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Копировать HTML для вставки",
    Options: "Параметры",
    HTML: "HTML",
    "Menu HTML": "HTML меню",
    "Menu editor mode": "Режим редактора меню",
    "Copied!": "Скопировано!",
    "Could not copy embed": "Не удалось скопировать код вставки",
    Advanced: "Дополнительно",
    "CSS class": "CSS-класс",
    Icon: "Значок",
    Description: "Описание",
    "Link rel": "Атрибут rel ссылки",
    "Open in new tab": "Открывать в новой вкладке",
  };

export const PAGE_LINK_COPY = ["Страница","Выберите страницу…","Страница не опубликована"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
