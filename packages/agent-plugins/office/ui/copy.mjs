const es = {
  Docs: 'Documentos',
  Spreadsheets: 'Hojas de cálculo',
  Slides: 'Diapositivas',
  Export: 'Exportar',
  Notes: 'Notas',
  Stickies: 'Notas adhesivas',
  'Opening Office…': 'Abriendo Office…',
  'No files found': 'No se encontraron archivos',
  'Open Office files': 'Abrir archivos de Office',
  'All': 'Todos',
  'Recent': 'Recientes',
  'Trash': 'Papelera',
  'New': 'Nuevo',
  'Show files': 'Mostrar archivos',
  'Search by name': 'Buscar por nombre',
  'Create': 'Crear',
  'Cancel': 'Cancelar',
  'Rename': 'Cambiar nombre',
  'File name': 'Nombre del archivo',
  'Loading files…': 'Cargando archivos…',
  'Create a file to get started.': 'Crea un archivo para empezar.',
  'Trash is empty': 'La papelera está vacía',
  'Files you move to Trash appear here.': 'Los archivos que muevas a la papelera aparecen aquí.',
  'Nothing matches your search': 'Nada coincide con tu búsqueda',
  'Try a different name.': 'Prueba con otro nombre.',
  'Rename {title}': 'Cambiar el nombre de {title}',
  'New name for {title}': 'Nuevo nombre para {title}',
  'Duplicate {title}': 'Duplicar {title}',
  'Move {title} to Trash': 'Mover {title} a la papelera',
  'Restore {title}': 'Restaurar {title}',
  'Import file': 'Importar archivo', 'Choose a Word, Markdown or text file': 'Elige un archivo de Word, Markdown o texto',
  'The Office file command failed.': 'No se pudo completar la operación con el archivo.',
};

export function officeTranslator({ locale, translate }) {
  const messages = locale?.split('-')[0].toLowerCase() === 'es' ? es : {};
  return (key) => translate?.(key, locale) ?? (Object.hasOwn(messages, key) ? messages[key] : key);
}
