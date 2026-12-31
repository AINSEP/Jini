
export const MENUS_LIST_I18N = {
    "Loading menus…": "Carregando menus…",
    "Build navigation menus for your theme's header and footer.":
      "Crie menus de navegação para o cabeçalho e o rodapé do seu tema.",
    Content: "Conteúdo",
    Menus: "Menus",
    "Add New": "Adicionar novo",
    "No menus yet.": "Ainda não há menus.",
    "Create your first menu to get started.": "Crie seu primeiro menu para começar.",
    Actions: "Ações",
    "Move to trash?": "Mover para a lixeira?",
    "Move to trash": "Mover para a lixeira",
    'Move "{title}" to trash?': "Mover \"{title}\" para a lixeira?",
    "This item changed since you loaded it. Reload and try again.": "Este item mudou desde que você o carregou. Atualize e tente novamente.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Carregando menu…",
    "Menu slug": "Slug do menu",
    Back: "Voltar",
    "New menu": "Novo menu",
    "Edit menu": "Editar menu",
    "Build this menu's items and where each one links to.": "Crie os itens deste menu e para onde cada um leva.",
    "Menu title": "Título do menu",
    URL: "URL",
    Route: "Rota",
    Entry: "Entrada",
    Term: "Termo",
    "+ child": "+ filho",
    "+ Add item": "+ Adicionar item",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Este menu mudou enquanto você editava. Suas alterações continuam aqui. Copie-as antes de recarregar.",
    "This menu is no longer available. Copy your edits before leaving.": "Este menu não está mais disponível. Copie suas alterações antes de sair.",
    "failed to load menu": "falha ao carregar o menu",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Remover \"{label}\"? Isso também removerá {count} item aninhado.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Remover \"{label}\"? Isso também removerá {count} itens aninhados.",
    "this item": "este item",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Nome da rota",
    "route name": "nome da rota",
    "Entry ID": "ID da entrada",
    "entry id": "id da entrada",
    "Term ID": "ID do termo",
    "term id": "id do termo",
    "Taxonomy": "Taxonomia",
    "taxonomy": "taxonomia",
    "Item label": "Rótulo do item",
    "Link type": "Tipo de link",
    "Move up": "Mover para cima",
    "Move item up": "Mover item para cima",
    "Move down": "Mover para baixo",
    "Move item down": "Mover item para baixo",
    "Add child item": "Adicionar item filho",
    "Remove item": "Remover item",
    "Choose a parent": "Escolher um item pai",
    "Move to parent": "Mover para o pai",
    "Move to top level": "Mover para o nível superior",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Copiar incorporação HTML",
    Options: "Opções",
    HTML: "HTML",
    "Menu HTML": "HTML do menu",
    "Menu editor mode": "Modo do editor de menu",
    "Copied!": "Copiado!",
    "Could not copy embed": "Não foi possível copiar a incorporação",
    Advanced: "Avançado",
    "CSS class": "Classe CSS",
    Icon: "Ícone",
    Description: "Descrição",
    "Link rel": "Atributo rel do link",
    "Open in new tab": "Abrir em nova aba",
  };

export const PAGE_LINK_COPY = ["Página","Escolha uma página…","Página não publicada"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
