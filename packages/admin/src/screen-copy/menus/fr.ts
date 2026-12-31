
export const MENUS_LIST_I18N = {
    "Loading menus…": "Chargement des menus…",
    "Build navigation menus for your theme's header and footer.":
      "Créez des menus de navigation pour l’en-tête et le pied de page de votre thème.",
    Content: "Contenu",
    Menus: "Menus",
    "Add New": "Ajouter",
    "No menus yet.": "Aucun menu pour le moment.",
    "Create your first menu to get started.": "Créez votre premier menu pour commencer.",
    Actions: "Actions",
    "Move to trash?": "Déplacer vers la corbeille ?",
    "Move to trash": "Déplacer vers la corbeille",
    'Move "{title}" to trash?': "Déplacer « {title} » vers la corbeille ?",
    "This item changed since you loaded it. Reload and try again.": "Cet élément a changé depuis son chargement. Actualisez et réessayez.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Chargement du menu…",
    "Menu slug": "Identifiant du menu dans l’URL",
    Back: "Retour",
    "New menu": "Nouveau menu",
    "Edit menu": "Modifier le menu",
    "Build this menu's items and where each one links to.": "Créez les éléments de ce menu et définissez leur destination.",
    "Menu title": "Titre du menu",
    URL: "URL",
    Route: "Route",
    Entry: "Entrée",
    Term: "Terme",
    "+ child": "+ enfant",
    "+ Add item": "+ Ajouter un élément",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Ce menu a changé pendant que vous le modifiiez. Vos modifications sont toujours là. Copiez-les avant de recharger.",
    "This menu is no longer available. Copy your edits before leaving.": "Ce menu n'est plus disponible. Copiez vos modifications avant de quitter.",
    "failed to load menu": "échec du chargement du menu",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Retirer « {label} » ? {count} élément imbriqué sera aussi retiré.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Retirer « {label} » ? {count} éléments imbriqués seront aussi retirés.",
    "this item": "cet élément",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Nom de la route",
    "route name": "nom de la route",
    "Entry ID": "ID de l’entrée",
    "entry id": "id de l’entrée",
    "Term ID": "ID du terme",
    "term id": "id du terme",
    "Taxonomy": "Taxonomie",
    "taxonomy": "taxonomie",
    "Item label": "Libellé de l’élément",
    "Link type": "Type de lien",
    "Move up": "Monter",
    "Move item up": "Monter l’élément",
    "Move down": "Descendre",
    "Move item down": "Descendre l’élément",
    "Add child item": "Ajouter un élément enfant",
    "Remove item": "Retirer l’élément",
    "Choose a parent": "Choisir un élément parent",
    "Move to parent": "Déplacer sous le parent",
    "Move to top level": "Déplacer au premier niveau",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Copier le code HTML intégré",
    Options: "Options",
    HTML: "HTML",
    "Menu HTML": "HTML du menu",
    "Menu editor mode": "Mode de l’éditeur de menu",
    "Copied!": "Copié !",
    "Could not copy embed": "Impossible de copier le code intégré",
    Advanced: "Avancé",
    "CSS class": "Classe CSS",
    Icon: "Icône",
    Description: "Description",
    "Link rel": "Attribut rel du lien",
    "Open in new tab": "Ouvrir dans un nouvel onglet",
  };

export const PAGE_LINK_COPY = ["Page","Choisissez une page…","Page non publiée"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
