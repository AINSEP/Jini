import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Atributo", "e.g. Enter your work email": "p. ej., Introduce tu correo de trabajo", "Existing fields cannot be removed once created": "Los campos existentes no se pueden eliminar una vez creados", "Loading submission…": "Cargando envío…", "Loading submissions…": "Cargando envíos…", "Form sections": "Secciones del formulario", "Loading form…": "Cargando formulario…", "Loading forms…": "Cargando formularios…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Campo desconocido",

    "Created / Updated": "Creado / Actualizado",
    "Created {created} · Updated {updated}": "Creado {created} · Actualizado {updated}",
    "Created {date}": "Creado {date}",
    "Updated {date}": "Actualizado {date}",
    "Builder": "Constructor",
    "HTML": "HTML",
    "Form authoring mode": "Modo de edición del formulario",
    "Form HTML": "HTML del formulario",
    "Copy HTML embed": "Copiar inserción HTML",
    "Copied!": "¡Copiado!",
    "Could not copy embed": "No se pudo copiar la inserción",
    "Send": "Enviar",
  };

export const FORMS_EDITOR_I18N = {
    // FormEditorReloadNotice (version-aware refresh)
    "This form changed since you opened it. Reload it to see the latest version.": "Este formulario cambió desde que lo abriste. Recárgalo para ver la versión más reciente.",
    "Reload form": "Recargar formulario",
    "Reloading discards your unsaved changes.": "Al recargar se descartan tus cambios sin guardar.",
    // FormEditorFieldsBody
    "Create form": "Crear formulario",
    // FormEditorHeaderText
    Form: "Formulario",
    "Configure a new form's fields.": "Configura los campos de este nuevo formulario.",
    "Configure this form's fields, or review its submissions.": "Configura los campos de este formulario, o revisa sus envíos.",
    // Tab strip (`rules.ts`'s `FORM_TABS`)
    Submissions: "Envíos",
    // FormEditor (main)
    "Back to forms": "Volver a los formularios",
    "Actions for form \"{name}\"": "Acciones para el formulario \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "¿Mover a la papelera?",
    "Move to trash": "Mover a la papelera",
    Move: "¿Mover",
    "to trash? It will disappear from the site and from this list.": "a la papelera? Desaparecerá del sitio y de esta lista.",
    // FieldAttributesDialog
    "Field attributes —": "Atributos del campo —",
    "CSS classes": "Clases CSS",
    "HTML attributes": "Atributos HTML",
    Value: "Valor",
    Remove: "Quitar",
    "Add attribute": "Agregar atributo",
    // FormFieldsEditor
    ID: "ID",
    Type: "Tipo",
    Req: "Oblig.",
    "Max length": "Longitud máx.",
    "Add field": "Agregar campo",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Texto corto", "Párrafo", "Correo electrónico", "Teléfono", "Dirección web", "Número", "Control deslizante", "Fecha", "Hora", "Fecha y hora",
    "Desplegable", "Lista de selección múltiple", "Botones de opción", "Casilla", "Casillas", "Interruptor", "Subida de archivo", "Valor oculto",
    "Texto", "Opciones", "Números y fechas", "Otros",
    "Ajustes del campo —", "Ajustes del campo \"{name}\"", "Clases CSS y atributos HTML", "Obligatorio", "Ajustes", "Texto de ejemplo",
    "Texto de ayuda", "Se muestra bajo el campo y lo leen los lectores de pantalla.", "Opciones",
    "La etiqueta es lo que ven los visitantes. El valor es lo que guarda el envío; sigue a la etiqueta hasta que lo edites.",
    "Etiqueta de la opción {n}", "Valor de la opción {n}", "Opción {n} seleccionada por defecto", "Subir opción {n}", "Bajar opción {n}", "Quitar opción {n}", "Añadir opción",
    "Predeterminado", "Marcada por defecto", "Ninguno", "Longitud", "Longitud mínima", "Mín.", "Máx.", "Patrón",
    "Opcional. Toda la respuesta debe coincidir, p. ej. [0-9]+ solo para dígitos. No se admiten grupos, | ni más de una repetición.",
    "Rango", "Paso", "Archivos", "Deja todo sin marcar para aceptar todos los tipos seguros: imágenes, vídeo y PDF.", "Imágenes", "Vídeos", "PDF", "Tamaño máximo (MB)",
    "La longitud debe ser un número entero.", "El mínimo no puede superar el máximo.", "Ese patrón no es compatible.", "Introduce números para mín., máx. y paso.",
    "El paso debe ser mayor que 0.", "Añade al menos una opción.", "Cada opción necesita una etiqueta y un valor único.", "El valor predeterminado debe ser un número.", "El tamaño máximo es de 10 MB.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["¿Descartar los cambios sin guardar?", "Los cambios de este formulario no se han guardado.", "Descartar cambios", "Seguir editando",
    "Las clases no tienen restricciones, p. ej., Tailwind md:col-span-2. Los nombres de atributo deben ser aria-*, data-* o un atributo de diseño seguro; los controladores de eventos como onclick se rechazan."];

export const FORMS_LIST_I18N = {
    Back: "Atrás",
    Content: "Contenido",
    Forms: "Formularios",
    "Manage the forms embedded across the site and their submissions.":
      "Administra los formularios incrustados en el sitio y sus envíos.",
    "New form": "Nuevo formulario",
    "No forms yet.": "Aún no hay formularios.",
    "Create your first form to start collecting submissions.":
      "Crea tu primer formulario para empezar a recibir envíos.",
    Slug: "Slug",
    Fields: "Campos",
    Notify: "Notificar",
    off: "desactivado",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Dónde llegan las respuestas",
    "Cargando proveedores de formularios…",
    "Las respuestas se guardan en la bandeja de entrada de este sitio.",
    "Las respuestas se comprueban con los campos de tu formulario.",
    "La protección contra spam está activada.",
    "Se bloquean los bots y los envíos repetidos. De forma predeterminada, un visitante puede enviar un formulario hasta 5 veces por minuto y no antes de 1 segundo después de abrirlo.",
    "Las páginas que exportes pueden tener menos protección. Si escribes tu propio código de inserción, conserva los campos ocultos del HTML copiado.",
    "Si cambias esto, se conservan tus campos y las respuestas anteriores. Después, vuelve a publicar todas las páginas que muestren este formulario.",
    "Este formulario no puede recibir respuestas porque su proveedor de formularios está desactivado o falla. Activa su plugin en Plugins o elige otro proveedor. Tu selección guardada se conserva y los demás cambios se siguen guardando.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    // FormSubmissionDetail / FormSubmissions
    "Back to submissions": "Volver a los envíos",
    "Submitted at": "Enviado el",
    "Schema hash": "Hash del esquema",
    "Technical details": "Detalles técnicos",
    "Source IP": "IP de origen",
    "Delete submission": "Eliminar envío",
    "Confirm delete": "Confirmar eliminación",
    "Delete permanently?": "¿Eliminar permanentemente?",
    "This cannot be undone.": "Esto no se puede deshacer.",
    "It will disappear from this list. You can restore it from the Trash.": "Desaparecerá de esta lista. Puedes restaurarlo desde la Papelera.",
    View: "Ver",
    "Load more": "Cargar más",
    "Loading…": "Cargando…",
    "No submissions yet.": "Aún no hay envíos.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "es": FIELD_SETTINGS_TRANSLATIONS } })["es"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "es": FORMS_LEAVE_GUARD_TRANSLATIONS } })["es"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "es": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["es"],
};
