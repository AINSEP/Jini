
export const MEDIA_ADDONS_I18N = {
    Close: "Fechar", "Previous asset": "Recurso anterior", "Next asset": "Próximo recurso", Media: "Mídia", "Loading media…": "Carregando mídia…", "Remote image URL": "URL da imagem remota", "Import from URL": "Importar da URL", "Importing…": "Importando…", "Imported image alt text (optional)": "Texto alternativo da imagem importada (opcional)", "Could not import media.": "Não foi possível importar a mídia.",
    "Created by": "Criado por", Unknown: "Desconhecido", Provider: "Provedor", Model: "Modelo", "Upload image": "Enviar imagem", Import: "Importar", "Enter an https:// image URL.": "Insira uma URL de imagem https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Os itens movidos agora para a lixeira são excluídos permanentemente após {days} dias. Os itens anteriores mantêm a data indicada em sua linha.", "Kept until deleted": "Mantido até ser excluído", "{days} days left": "Restam {days} dias", "Trash is empty.": "A lixeira está vazia.", "Media you trash appears here.": "As mídias que você enviar para a lixeira aparecem aqui.", Restore: "Restaurar", "failed to restore": "falha ao restaurar", "Long image": "Imagem longa",
    "That media item wasn't found.": "Esse item de mídia não foi encontrado.", "Extra large": "Extragrande", "Size": "Tamanho", "Small": "Pequeno", "Medium": "Médio", "Large": "Grande", "Upload video": "Enviar vídeo", "Upload image or video": "Enviar imagem ou vídeo",
    "Video captions": "Legendas do vídeo", "WebVTT file": "Arquivo WebVTT", "No captions": "Sem legendas", "Could not load caption files.": "Não foi possível carregar os arquivos de legendas.", "Caption language": "Idioma das legendas", "Caption label": "Rótulo das legendas", "This file is too large to upload here. The limit is {limit} MiB.": "Este arquivo é grande demais para ser enviado aqui. O limite é de {limit} MiB.", "more media could not be loaded": "não foi possível carregar mais mídia",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Excluir permanentemente?",
    "Delete permanently": "Excluir permanentemente",
    "Permanently delete": "Excluir permanentemente",
    "This cannot be undone.": "Isso não pode ser desfeito.",
    "Close editing": "Fechar edição",
    "Edit metadata": "Editar metadados",
    Trash: "Lixeira",
    Edit: "Editar",
    Replace: "Substituir",
    Remove: "Remover",
    "Media unavailable": "Mídia indisponível",
    "Broken media reference": "Referência de mídia quebrada",
    "Edit this instance": "Editar esta instância",
    "Actions for \"{title}\"": "Ações para \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Editando",
    Title: "Título",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Legenda",
    Credit: "Crédito",
    "Width (px)": "Largura (px)",
    "Height (px)": "Altura (px)",
    "CSS class (optional)": "Classe CSS (opcional)",
    "File URL": "URL do arquivo",
    "Embed code": "Código de incorporação",
    sha256: "sha256",
    Copied: "Copiado",
    Copy: "Copiar",
    "Saving…": "Salvando…",
    Save: "Salvar",
    Cancel: "Cancelar",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Selecionar {title}",
    "{count} selected": "{count} selecionados",
    "Move to Trash": "Mover para a lixeira",
    "failed to load media": "falha ao carregar mídia",
    "upload failed": "falha no envio",
    "delete failed": "falha ao excluir",
    "failed to save media metadata": "falha ao salvar os metadados da mídia",
    "Drop the file to upload": "Solte o arquivo para enviar",
    "This file type can't be uploaded here.": "Este tipo de arquivo não pode ser enviado aqui.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "Atributos HTML (opcional)",
    "Event handler attributes like '{attribute}' are not allowed.": "Atributos de manipulador de eventos como '{attribute}' não são permitidos.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' não pode usar um valor javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' não pode usar um valor de estilo inseguro.",
    "Could not parse HTML attributes near '{fragment}'.": "Não foi possível analisar os atributos HTML perto de '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' não é um atributo HTML permitido.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Conteúdo",
    "Upload and manage image and video assets used across the site.":
      "Envie e gerencie os recursos de imagem e vídeo usados em todo o site.",
    All: "Todos",
    Images: "Imagens",
    Videos: "Vídeos",
    "External Providers": "Provedores externos",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Ainda não há imagens.",
    "No videos yet.": "Ainda não há vídeos.",
    "Uploaded images appear here once you add them.": "As imagens enviadas aparecerão aqui.",
    "Uploaded videos appear here once you add them.": "Os vídeos enviados aparecerão aqui.",
    "Some items have no detected type and aren't shown in this tab.": "Alguns itens não têm um tipo detectado e não são exibidos nesta aba.",
    "You can find them on the All tab.": "Você pode encontrá-los na aba Todos.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Ordenar por",
    "Created (newest first)": "Criação (mais recente primeiro)",
    "Alphabetical (A–Z)": "Alfabética (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Editar \"{title}\"",
    "View \"{title}\" larger": "Ver \"{title}\" ampliado",
    "native": "tamanho original",
    "failed to read file": "não foi possível ler o arquivo",
    "File to upload": "Arquivo para enviar",
    "Choose file": "Selecionar arquivo",
    "No file chosen": "Nenhum arquivo selecionado",
    "Alt text (optional)": "Texto alternativo (opcional)",
    "Uploading…": "Enviando…",
    Upload: "Enviar",
    "No media uploaded yet.": "Ainda não há mídia enviada.",
    "Use Upload image above to add your first file.": "Use Enviar imagem acima para adicionar seu primeiro arquivo.",
    "Preview not available": "Pré-visualização não disponível",
    "Untitled asset": "Recurso sem título",
    "Download original": "Baixar original",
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
