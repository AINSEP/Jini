
export const MENUS_LIST_I18N = {
    "Loading menus…": "Menük betöltése…",
    "Build navigation menus for your theme's header and footer.":
      "Hozzon létre navigációs menüket a téma fejlécéhez és láblécéhez.",
    Content: "Tartalom",
    Menus: "Menük",
    "Add New": "Új hozzáadása",
    "No menus yet.": "Még nincs menü.",
    "Create your first menu to get started.": "Hozza létre az első menüjét a kezdéshez.",
    Actions: "Műveletek",
    "Move to trash?": "Áthelyezed a kukába?",
    "Move to trash": "Áthelyezés a kukába",
    'Move "{title}" to trash?': "Áthelyezed \"{title}\" elemet a kukába?",
    "This item changed since you loaded it. Reload and try again.": "Ez az elem megváltozott a betöltés óta. Frissítsen, és próbálja újra.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Menü betöltése…",
    "Menu slug": "Menü URL-azonosítója",
    Back: "Vissza",
    "New menu": "Új menü",
    "Edit menu": "Menü szerkesztése",
    "Build this menu's items and where each one links to.":
      "Hozza létre a menü elemeit, és állítsa be, hová mutasson mindegyik.",
    "Menu title": "Menü címe",
    URL: "URL",
    Route: "Útvonal",
    Entry: "Bejegyzés",
    Term: "Kifejezés",
    "+ child": "+ alelem",
    "+ Add item": "+ Elem hozzáadása",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Ez a menü szerkesztés közben megváltozott. A módosításai még itt vannak. Másolja ki őket újratöltés előtt.",
    "This menu is no longer available. Copy your edits before leaving.": "Ez a menü már nem érhető el. Kilépés előtt másolja ki a módosításait.",
    "failed to load menu": "a menü betöltése nem sikerült",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Eltávolítja: „{label}”? Ezzel {count} beágyazott elem is törlődik.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Eltávolítja: „{label}”? Ezzel {count} beágyazott elem is törlődik.",
    "this item": "ez az elem",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Útvonal neve",
    "route name": "útvonal neve",
    "Entry ID": "Bejegyzésazonosító",
    "entry id": "bejegyzésazonosító",
    "Term ID": "Kifejezésazonosító",
    "term id": "kifejezésazonosító",
    "Taxonomy": "Taxonómia",
    "taxonomy": "taxonómia",
    "Item label": "Elem felirata",
    "Link type": "Hivatkozás típusa",
    "Move up": "Mozgatás felfelé",
    "Move item up": "Elem mozgatása felfelé",
    "Move down": "Mozgatás lefelé",
    "Move item down": "Elem mozgatása lefelé",
    "Add child item": "Alárendelt elem hozzáadása",
    "Remove item": "Elem eltávolítása",
    "Choose a parent": "Szülőelem kiválasztása",
    "Move to parent": "Áthelyezés a szülő alá",
    "Move to top level": "Áthelyezés a legfelső szintre",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML-beágyazás másolása",
    Options: "Beállítások",
    HTML: "HTML",
    "Menu HTML": "Menü HTML",
    "Menu editor mode": "Menüszerkesztő módja",
    "Copied!": "Másolva!",
    "Could not copy embed": "A beágyazás másolása nem sikerült",
    Advanced: "Speciális",
    "CSS class": "CSS-osztály",
    Icon: "Ikon",
    Description: "Leírás",
    "Link rel": "A hivatkozás rel attribútuma",
    "Open in new tab": "Megnyitás új lapon",
  };

export const PAGE_LINK_COPY = ["Oldal","Válasszon oldalt…","Az oldal nincs közzétéve"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
