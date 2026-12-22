const es = {
  Docs: 'Documentos',
  Spreadsheets: 'Hojas de cálculo',
  Slides: 'Diapositivas',
  Export: 'Exportar',
  Notes: 'Notas',
  Stickies: 'Notas adhesivas',
  'Opening Office…': 'Abriendo Office…',
  'Saving your last changes…': 'Guardando los últimos cambios…',
  'Saving took too long, so your last changes may be missing.': 'El guardado tardó demasiado; es posible que falten los últimos cambios.',
  'Your last changes were not saved.': 'No se guardaron los últimos cambios.',
  'No files found': 'No se encontraron archivos',
  'Open Office files': 'Abrir archivos de Office',
};

export function officeTranslator({ locale, translate }) {
  const messages = locale?.split('-')[0].toLowerCase() === 'es' ? es : {};
  return (key) => translate?.(key, locale) ?? (Object.hasOwn(messages, key) ? messages[key] : key);
}
