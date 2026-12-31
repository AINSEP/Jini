import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Atributo", "e.g. Enter your work email": "ex.: Informe seu e-mail profissional", "Existing fields cannot be removed once created": "Campos existentes não podem ser removidos depois de criados", "Loading submission…": "Carregando envio…", "Loading submissions…": "Carregando envios…", "Form sections": "Seções do formulário", "Loading form…": "Carregando formulário…", "Loading forms…": "Carregando formulários…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Campo desconhecido",

    "Created / Updated": "Criado / Atualizado",
    "Created {created} · Updated {updated}": "Criado {created} · Atualizado {updated}",
    "Created {date}": "Criado {date}",
    "Updated {date}": "Atualizado {date}",
    "Builder": "Construtor",
    "HTML": "HTML",
    "Form authoring mode": "Modo de edição do formulário",
    "Form HTML": "HTML do formulário",
    "Copy HTML embed": "Copiar incorporação HTML",
    "Copied!": "Copiado!",
    "Could not copy embed": "Não foi possível copiar a incorporação",
    "Send": "Enviar",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Este formulário mudou desde que você o abriu. Recarregue-o para ver a versão mais recente.",
    "Reload form": "Recarregar formulário",
    "Reloading discards your unsaved changes.": "Recarregar descarta suas alterações não salvas.",
    "Create form": "Criar formulário",
    Form: "Formulário",
    "Configure a new form's fields.": "Configure os campos de um novo formulário.",
    "Configure this form's fields, or review its submissions.": "Configure os campos deste formulário, ou revise seus envios.",
    Submissions: "Envios",
    "Back to forms": "Voltar para os formulários",
    "Actions for form \"{name}\"": "Ações para o formulário \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Mover para a lixeira?",
    "Move to trash": "Mover para a lixeira",
    Move: "Mover",
    "to trash? It will disappear from the site and from this list.": "para a lixeira? Ela desaparecerá do site e desta lista.",
    "Field attributes —": "Atributos do campo —",
    "CSS classes": "Classes CSS",
    "HTML attributes": "Atributos HTML",
    Value: "Valor",
    Remove: "Remover",
    "Add attribute": "Adicionar atributo",
    ID: "ID",
    Type: "Tipo",
    Req: "Obrig.",
    "Max length": "Comprimento máx.",
    "Add field": "Adicionar campo",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Texto curto", "Parágrafo", "E-mail", "Telefone", "Endereço do site", "Número", "Controle deslizante", "Data", "Hora", "Data e hora",
    "Lista suspensa", "Lista de seleção múltipla", "Botões de opção", "Caixa de seleção", "Caixas de seleção", "Interruptor", "Envio de arquivo", "Valor oculto",
    "Texto", "Opções", "Números e datas", "Outros",
    "Configurações do campo —", "Configurações do campo \"{name}\"", "Classes CSS e atributos HTML", "Obrigatório", "Configurações", "Texto de exemplo",
    "Texto de ajuda", "Exibido abaixo do campo e lido por leitores de tela.", "Opções",
    "O rótulo é o que os visitantes veem. O valor é o que o envio armazena; ele segue o rótulo até você editá-lo.",
    "Rótulo da opção {n}", "Valor da opção {n}", "Opção {n} selecionada por padrão", "Mover opção {n} para cima", "Mover opção {n} para baixo", "Remover opção {n}", "Adicionar opção",
    "Padrão", "Marcada por padrão", "Nenhum", "Comprimento", "Comprimento mínimo", "Mín.", "Máx.", "Padrão de texto",
    "Opcional. A resposta inteira deve corresponder, por ex. [0-9]+ só para dígitos. Grupos, | e mais de uma repetição não são aceitos.",
    "Intervalo", "Incremento", "Arquivos", "Deixe tudo desmarcado para aceitar todos os tipos seguros: imagens, vídeo e PDF.", "Imagens", "Vídeos", "PDF", "Tamanho máximo (MB)",
    "O comprimento deve ser um número inteiro.", "O mínimo não pode ser maior que o máximo.", "Esse padrão não é aceito.", "Informe números para mín., máx. e incremento.",
    "O incremento deve ser maior que 0.", "Adicione pelo menos uma opção.", "Cada opção precisa de um rótulo e de um valor único.", "O padrão deve ser um número.", "O tamanho máximo é 10 MB.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Descartar alterações não salvas?", "As alterações neste formulário não foram salvas.", "Descartar alterações", "Continuar editando",
    "As classes não têm restrições, ex.: Tailwind md:col-span-2. Os nomes de atributo devem ser aria-*, data-* ou um atributo de layout seguro; manipuladores de eventos como onclick são rejeitados."];

export const FORMS_LIST_I18N = {
    Back: "Voltar",
    Content: "Conteúdo",
    Forms: "Formulários",
    "Manage the forms embedded across the site and their submissions.":
      "Gerencie os formulários incorporados no site e seus envios.",
    "New form": "Novo formulário",
    "No forms yet.": "Ainda não há formulários.",
    "Create your first form to start collecting submissions.": "Crie seu primeiro formulário para começar a receber envios.",
    Slug: "Slug",
    Fields: "Campos",
    Notify: "Notificar",
    off: "desativado",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Para onde vão as respostas",
    "Carregando provedores de formulário…",
    "As respostas são salvas na caixa de entrada deste site.",
    "As respostas são conferidas com os campos do seu formulário.",
    "A proteção contra spam está ativada.",
    "Robôs e envios repetidos são bloqueados. Por padrão, um visitante pode enviar um formulário até 5 vezes por minuto, e não antes de 1 segundo depois de abri-lo.",
    "Páginas exportadas podem ter menos proteção. Se você escrever seu próprio código de incorporação, mantenha os campos ocultos do HTML copiado.",
    "Se você mudar isto, seus campos e respostas anteriores são mantidos. Depois, publique novamente todas as páginas que mostram este formulário.",
    "Este formulário não pode receber respostas porque o provedor de formulários está desativado ou com falha. Ative o plugin em Plugins ou escolha outro provedor. Sua seleção salva é mantida, e as outras alterações continuam sendo salvas.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Voltar para os envios",
    "Submitted at": "Enviado em",
    "Schema hash": "Hash do esquema",
    "Technical details": "Detalhes técnicos",
    "Source IP": "IP de origem",
    "Delete submission": "Excluir envio",
    "Confirm delete": "Confirmar exclusão",
    "Delete permanently?": "Excluir permanentemente?",
    "This cannot be undone.": "Isso não pode ser desfeito.",
    "It will disappear from this list. You can restore it from the Trash.": "Ela desaparecerá desta lista. Você pode restaurá-la a partir da Lixeira.",
    View: "Ver",
    "Load more": "Carregar mais",
    "Loading…": "Carregando…",
    "No submissions yet.": "Ainda não há envios.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "pt-BR": FIELD_SETTINGS_TRANSLATIONS } })["pt-BR"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "pt-BR": FORMS_LEAVE_GUARD_TRANSLATIONS } })["pt-BR"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "pt-BR": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["pt-BR"],
};
