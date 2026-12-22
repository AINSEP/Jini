const spanish = {
  'Spreadsheets': 'Hojas de cálculo',
  'Spreadsheet grid': 'Cuadrícula de la hoja de cálculo',
  'Ask AI': 'Completar con IA',
  'Open file': 'Abrir archivo',
  'Export spreadsheet': 'Exportar libro de cálculo',
  'Export XLSX': 'Exportar XLSX',
  'Export active tab as CSV': 'Exportar la hoja activa como CSV',
  'Opening spreadsheet…': 'Abriendo hoja de cálculo…',
  'Suggestions awaiting review': 'Sugerencias pendientes de revisión',
  'Accept suggestions': 'Aceptar sugerencias',
  'Undo': 'Deshacer',
  'Retry saving spreadsheet': 'Volver a intentar guardar el libro',
  'Load latest version': 'Cargar la versión más reciente',
  'Dismiss': 'Cerrar',
  'Your changes were not saved. Apply these cell values again if you still want them. Formatting and layout changes are not listed.': 'Tus cambios no se guardaron. Vuelve a aplicar estos valores de celda si aún los quieres. Los cambios de formato y diseño no aparecen en la lista.',
  '(cleared)': '(vacía)',
  'This worksheet is empty.': 'Esta hoja está vacía.',
  'Enter numeric values in the second chart column.': 'Introduce valores numéricos en la segunda columna del gráfico.',
  'The requested worksheet is unavailable.': 'La hoja solicitada no está disponible.',
  'Choose an unencrypted XLSX workbook.': 'Elige un libro XLSX sin cifrar.',
  'Edit the top-left cell of a merged range.': 'Edita la celda superior izquierda del intervalo combinado.',
  'Finish the active cell edit to save.': 'Termina de editar la celda activa para guardar.',
};

export function spreadsheetCopy(locale, message) {
  return locale?.split('-')[0] === 'es' ? spanish[message] ?? message : message;
}
