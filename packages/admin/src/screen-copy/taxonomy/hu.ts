
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Még nincsenek taxonómiák",
    "Copy HTML embed": "HTML-beágyazás másolása",
    "Copied!": "Másolva!",
    "Could not copy embed": "A beágyazás másolása nem sikerült",
    Content: "Tartalom",
    "Categories & Tags": "Kategóriák és címkék",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Rendszerezze a tartalmat taxonómiákkal és kifejezésekkel — kategóriákkal, címkékkel és bármilyen egyéni hierarchiával, amelyet meghatároz.",
    "New taxonomy": "Új taxonómia",
    "+ Add term": "+ Kifejezés hozzáadása",
    "New term in {name}": "Új kifejezés itt: {name}",
    "Term name": "Kifejezés neve",
    "(top level)": "(legfelső szint)",
    "Add term": "Kifejezés hozzáadása",
    Hierarchical: "Hierarchikus",
    "Create taxonomy": "Taxonómia létrehozása",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Összevonás másik kifejezéssel",
    "Choose a term…": "Válasszon kifejezést…",
    "Planning…": "Tervezés…",
    "Plan merge": "Összevonás tervezése",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Ez áthelyezi a(z) {count} átfedő tartalom-hozzárendelést a célkifejezésre, és összevonja",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "vele. A megerősítés egyszer használatos végrehajtási tokent ad ki — még semmi sincs összevonva.",
    "Confirming…": "Megerősítés…",
    "Confirm merge": "Összevonás megerősítése",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Megerősítve. A végrehajtás azonnal összevonja a kifejezéseket — ez a művelet nem vonható vissza.",
    "Merging…": "Összevonás…",
    "Execute merge": "Összevonás végrehajtása",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Szülő",
    Version: "Verzió",
    Rename: "Átnevezés",
    "Delete term": "Kifejezés törlése",
    "Delete taxonomy": "Taxonómia törlése",
    "Move to trash?": "Áthelyezed a kukába?",
    "Move to trash": "Áthelyezés a kukába",
    'Move "{name}" to trash?': "Áthelyezed \"{name}\" elemet a kukába?",
    'Move "{name}" and its terms to trash?': "Áthelyezed \"{name}\" elemet és kifejezéseit a kukába?",
    "No terms yet.": "Még nincs kifejezés.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "A név megadása kötelező.",
    "Failed to create taxonomy": "Nem sikerült létrehozni a taxonómiát",
    "Failed to create term": "Nem sikerült létrehozni a kifejezést",
    "Renamed.": "Átnevezve.",
    "Failed to rename term": "Nem sikerült átnevezni a kifejezést",
    "failed to load taxonomies": "a taxonómiák betöltése sikertelen",
    "Failed to delete term": "Nem sikerült törölni a kifejezést",
    "Failed to delete taxonomy": "Nem sikerült törölni a taxonómiát",
    "Failed to plan the merge": "Nem sikerült megtervezni az összevonást",
    "Failed to confirm the merge": "Nem sikerült megerősíteni az összevonást",
    "Failed to execute the merge": "Nem sikerült végrehajtani az összevonást",
    "Actions for taxonomy \"{name}\"": "Műveletek: taxonómia \"{name}\"",
    "Actions for term \"{name}\"": "Műveletek: kifejezés \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Több megjelenítése", "Show less": "Kevesebb megjelenítése", "Search terms": "Kifejezések keresése" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Írj be egy nevet, majd nyomd meg az Entert" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Jelöld be a megfelelő kategóriákat és címkéket, majd ments.", "Save categories & tags": "Kategóriák és címkék mentése", "Categories & tags saved.": "Kategóriák és címkék mentve.", "Failed to save categories & tags": "Nem sikerült menteni a kategóriákat és címkéket", "Loading categories & tags…": "Kategóriák és címkék betöltése…", "Failed to load categories & tags": "Nem sikerült betölteni a kategóriákat és címkéket" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
