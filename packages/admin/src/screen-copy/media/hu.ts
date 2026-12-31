
export const MEDIA_ADDONS_I18N = {
    Close: "Bezárás", "Previous asset": "Előző elem", "Next asset": "Következő elem", Media: "Média", "Loading media…": "Média betöltése…", "Remote image URL": "Távoli kép URL-címe", "Import from URL": "Importálás URL-ről", "Importing…": "Importálás…", "Imported image alt text (optional)": "Az importált kép helyettesítő szövege (nem kötelező)", "Could not import media.": "A média importálása sikertelen.",
    "Created by": "Létrehozta", Unknown: "Ismeretlen", Provider: "Szolgáltató", Model: "Modell", "Upload image": "Kép feltöltése", Import: "Importálás", "Enter an https:// image URL.": "Adj meg egy https:// kép URL-t.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "A most kukába helyezett elemek {days} nap után végleg törlődnek. A korábbi elemeknél a sorukban látható dátum marad érvényben.", "Kept until deleted": "Törlésig megmarad", "{days} days left": "{days} nap van hátra", "Trash is empty.": "A kuka üres.", "Media you trash appears here.": "A kukába helyezett média itt jelenik meg.", Restore: "Visszaállítás", "failed to restore": "a visszaállítás sikertelen", "Long image": "Hosszú kép",
    "That media item wasn't found.": "Ez a médiaelem nem található.", "Extra large": "Extra nagy", "Size": "Méret", "Small": "Kicsi", "Medium": "Közepes", "Large": "Nagy", "Upload video": "Videó feltöltése", "Upload image or video": "Kép vagy videó feltöltése",
    "Video captions": "Videó feliratai", "WebVTT file": "WebVTT-fájl", "No captions": "Nincs felirat", "Could not load caption files.": "Nem sikerült betölteni a feliratfájlokat.", "Caption language": "Felirat nyelve", "Caption label": "Felirat címkéje", "This file is too large to upload here. The limit is {limit} MiB.": "Ez a fájl túl nagy ahhoz, hogy itt feltöltsd. A korlát {limit} MiB.", "more media could not be loaded": "nem sikerült további médiát betölteni",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Véglegesen törlöd?",
    "Delete permanently": "Végleges törlés",
    "Permanently delete": "Véglegesen törlöd",
    "This cannot be undone.": "Ez nem vonható vissza.",
    "Close editing": "Szerkesztés bezárása",
    "Edit metadata": "Metaadatok szerkesztése",
    Trash: "Kuka",
    Edit: "Szerkesztés",
    Replace: "Csere",
    Remove: "Eltávolítás",
    "Media unavailable": "A média nem érhető el",
    "Broken media reference": "Hibás médiahivatkozás",
    "Edit this instance": "A példány szerkesztése",
    "Actions for \"{title}\"": "Műveletek: \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Szerkesztés",
    Title: "Cím",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Felirat",
    Credit: "Forrás",
    "Width (px)": "Szélesség (px)",
    "Height (px)": "Magasság (px)",
    "CSS class (optional)": "CSS-osztály (opcionális)",
    "File URL": "Fájl URL",
    "Embed code": "Beágyazási kód",
    sha256: "sha256",
    Copied: "Másolva",
    Copy: "Másolás",
    "Saving…": "Mentés…",
    Save: "Mentés",
    Cancel: "Mégse",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "{title} kiválasztása",
    "{count} selected": "{count} kijelölve",
    "Move to Trash": "Áthelyezés a kukába",
    "failed to load media": "nem sikerült betölteni a médiát",
    "upload failed": "a feltöltés sikertelen",
    "delete failed": "a törlés sikertelen",
    "failed to save media metadata": "nem sikerült elmenteni a média metaadatait",
    "Drop the file to upload": "Ejtse ide a fájlt a feltöltéshez",
    "This file type can't be uploaded here.": "Ez a fájltípus itt nem tölthető fel.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML-attribútumok (opcionális)",
    "Event handler attributes like '{attribute}' are not allowed.": "Az olyan eseménykezelő attribútumok, mint a '{attribute}', nem engedélyezettek.",
    "'{attribute}' cannot use a javascript: value.": "A(z) '{attribute}' nem használhat javascript: értéket.",
    "'{attribute}' cannot use an unsafe style value.": "A(z) '{attribute}' nem használhat nem biztonságos stílusértéket.",
    "Could not parse HTML attributes near '{fragment}'.": "Nem sikerült feldolgozni a HTML-attribútumokat a(z) '{fragment}' közelében.",
    "'{attribute}' is not an allowed HTML attribute.": "A(z) '{attribute}' nem engedélyezett HTML-attribútum.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Tartalom",
    "Upload and manage image and video assets used across the site.":
      "Töltsd fel és kezeld a webhely egészén használt kép- és videótartalmakat.",
    All: "Összes",
    Images: "Képek",
    Videos: "Videók",
    "External Providers": "Külső szolgáltatók",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Még nincsenek képek.",
    "No videos yet.": "Még nincsenek videók.",
    "Uploaded images appear here once you add them.": "A feltöltött képek itt jelennek meg.",
    "Uploaded videos appear here once you add them.": "A feltöltött videók itt jelennek meg.",
    "Some items have no detected type and aren't shown in this tab.": "Néhány elem típusa nem ismerhető fel, ezért nem jelenik meg ezen a lapon.",
    "You can find them on the All tab.": "Az Összes lapon találhatók.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Rendezés",
    "Created (newest first)": "Létrehozás (legújabb elöl)",
    "Alphabetical (A–Z)": "Alfabetikus (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "„{title}” szerkesztése",
    "View \"{title}\" larger": "„{title}” nagyítása",
    "native": "eredeti méret",
    "failed to read file": "nem sikerült beolvasni a fájlt",
    "File to upload": "Feltöltendő fájl",
    "Choose file": "Fájl kiválasztása",
    "No file chosen": "Nincs kiválasztott fájl",
    "Alt text (optional)": "Alternatív szöveg (opcionális)",
    "Uploading…": "Feltöltés…",
    Upload: "Feltöltés",
    "No media uploaded yet.": "Még nincs feltöltött médiafájl.",
    "Use Upload image above to add your first file.": "Az első fájl hozzáadásához használd fent a Kép feltöltése gombot.",
    "Preview not available": "Az előnézet nem érhető el",
    "Untitled asset": "Névtelen elem",
    "Download original": "Eredeti letöltése",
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
