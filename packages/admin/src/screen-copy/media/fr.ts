
export const MEDIA_ADDONS_I18N = {
    Close: "Fermer", "Previous asset": "Élément précédent", "Next asset": "Élément suivant", Media: "Médias", "Loading media…": "Chargement des médias…", "Remote image URL": "URL de l’image distante", "Import from URL": "Importer depuis une URL", "Importing…": "Importation…", "Imported image alt text (optional)": "Texte alternatif de l’image importée (facultatif)", "Could not import media.": "Impossible d’importer le média.",
    "Created by": "Créé par", Unknown: "Inconnu", Provider: "Fournisseur", Model: "Modèle", "Upload image": "Téléverser une image", Import: "Importer", "Enter an https:// image URL.": "Saisissez une URL d’image https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Les éléments placés maintenant dans la corbeille sont supprimés définitivement après {days} jours. Les éléments précédents conservent la date indiquée sur leur ligne.", "Kept until deleted": "Conservé jusqu’à suppression", "{days} days left": "Il reste {days} jours", "Trash is empty.": "La corbeille est vide.", "Media you trash appears here.": "Les médias mis à la corbeille apparaissent ici.", Restore: "Restaurer", "failed to restore": "échec de la restauration", "Long image": "Image longue",
    "That media item wasn't found.": "Ce média est introuvable.", "Extra large": "Très grande", "Size": "Taille", "Small": "Petite", "Medium": "Moyenne", "Large": "Grande", "Upload video": "Téléverser une vidéo", "Upload image or video": "Téléverser une image ou une vidéo",
    "Video captions": "Sous-titres de la vidéo", "WebVTT file": "Fichier WebVTT", "No captions": "Aucun sous-titre", "Could not load caption files.": "Impossible de charger les fichiers de sous-titres.", "Caption language": "Langue des sous-titres", "Caption label": "Libellé des sous-titres", "This file is too large to upload here. The limit is {limit} MiB.": "Ce fichier est trop volumineux pour être téléversé ici. La limite est de {limit} Mio.", "more media could not be loaded": "impossible de charger plus de médias",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Supprimer définitivement ?",
    "Delete permanently": "Supprimer définitivement",
    "Permanently delete": "Supprimer définitivement",
    "This cannot be undone.": "Cette action est irréversible.",
    "Close editing": "Fermer l'édition",
    "Edit metadata": "Modifier les métadonnées",
    Trash: "Corbeille",
    Edit: "Modifier",
    Replace: "Remplacer",
    Remove: "Retirer",
    "Media unavailable": "Média indisponible",
    "Broken media reference": "Référence média cassée",
    "Edit this instance": "Modifier cette instance",
    "Actions for \"{title}\"": "Actions pour \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Modification",
    Title: "Titre",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Légende",
    Credit: "Crédit",
    "Width (px)": "Largeur (px)",
    "Height (px)": "Hauteur (px)",
    "CSS class (optional)": "Classe CSS (facultatif)",
    "File URL": "URL du fichier",
    "Embed code": "Code d'intégration",
    sha256: "sha256",
    Copied: "Copié",
    Copy: "Copier",
    "Saving…": "Enregistrement…",
    Save: "Enregistrer",
    Cancel: "Annuler",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Sélectionner {title}",
    "{count} selected": "{count} sélectionnés",
    "Move to Trash": "Mettre à la corbeille",
    "failed to load media": "échec du chargement du média",
    "upload failed": "échec du téléversement",
    "delete failed": "échec de la suppression",
    "failed to save media metadata": "échec de l'enregistrement des métadonnées du média",
    "Drop the file to upload": "Déposez le fichier pour le téléverser",
    "This file type can't be uploaded here.": "Ce type de fichier ne peut pas être téléversé ici.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "Attributs HTML (facultatif)",
    "Event handler attributes like '{attribute}' are not allowed.": "Les attributs de gestionnaire d'événements comme '{attribute}' ne sont pas autorisés.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' ne peut pas utiliser une valeur javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' ne peut pas utiliser une valeur de style non sécurisée.",
    "Could not parse HTML attributes near '{fragment}'.": "Impossible d'analyser les attributs HTML près de '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' n'est pas un attribut HTML autorisé.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Contenu",
    "Upload and manage image and video assets used across the site.":
      "Téléversez et gérez les ressources images et vidéo utilisées sur l'ensemble du site.",
    All: "Tous",
    Images: "Images",
    Videos: "Vidéos",
    "External Providers": "Fournisseurs externes",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Aucune image pour l'instant.",
    "No videos yet.": "Aucune vidéo pour l'instant.",
    "Uploaded images appear here once you add them.": "Les images téléversées apparaîtront ici.",
    "Uploaded videos appear here once you add them.": "Les vidéos téléversées apparaîtront ici.",
    "Some items have no detected type and aren't shown in this tab.": "Le type de certains éléments n'a pas été détecté ; ils ne sont pas affichés dans cet onglet.",
    "You can find them on the All tab.": "Vous les trouverez dans l'onglet Tous.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Trier par",
    "Created (newest first)": "Création (plus récent d'abord)",
    "Alphabetical (A–Z)": "Alphabétique (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Modifier « {title} »",
    "View \"{title}\" larger": "Agrandir « {title} »",
    "native": "taille d’origine",
    "failed to read file": "impossible de lire le fichier",
    "File to upload": "Fichier à téléverser",
    "Choose file": "Choisir un fichier",
    "No file chosen": "Aucun fichier sélectionné",
    "Alt text (optional)": "Texte alternatif (facultatif)",
    "Uploading…": "Téléversement…",
    Upload: "Téléverser",
    "No media uploaded yet.": "Aucun média téléversé pour le moment.",
    "Use Upload image above to add your first file.": "Utilisez Téléverser une image ci-dessus pour ajouter votre premier fichier.",
    "Preview not available": "Aperçu non disponible",
    "Untitled asset": "Élément sans titre",
    "Download original": "Télécharger l'original",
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
