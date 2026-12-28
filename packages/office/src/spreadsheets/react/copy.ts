/** English is the message key; a host translator or this table supplies other languages. */
const spanish: Readonly<Record<string, string>> = {
  'Spreadsheet tools': 'Herramientas de hoja de cálculo', 'More tools': 'Más herramientas',
  'File': 'Archivo', 'Edit': 'Editar', 'Insert': 'Insertar', 'Spreadsheet menu': 'Menú de la hoja de cálculo', 'Back': 'Volver',
  'Export XLSX': 'Exportar XLSX', 'Export active tab as CSV': 'Exportar la hoja activa como CSV', 'Import': 'Importar',
  'Rename': 'Cambiar nombre', 'Duplicate': 'Duplicar', 'Move to trash': 'Mover a la papelera',
  'Undo': 'Deshacer', 'Redo': 'Rehacer', 'Copy': 'Copiar', 'Paste': 'Pegar', 'Copy formatting': 'Copiar formato',
  'Clear formatting': 'Borrar formato', 'Find and replace': 'Buscar y reemplazar', 'Highlight row and column': 'Resaltar fila y columna',
  'Row above': 'Fila encima', 'Row below': 'Fila debajo', 'Column left': 'Columna a la izquierda', 'Column right': 'Columna a la derecha',
  'New sheet': 'Hoja nueva', 'Chart': 'Gráfico', 'Sort A to Z': 'Ordenar de la A a la Z', 'Sort Z to A': 'Ordenar de la Z a la A',
  'Filter': 'Filtro', 'Link': 'Enlace', 'Comment': 'Comentario', 'Note': 'Nota', 'Conditional formatting': 'Formato condicional',
  'Checkbox': 'Casilla de verificación', 'Drop-down list': 'Lista desplegable', 'Data validation': 'Validación de datos',
  'Picture': 'Imagen', 'Table': 'Tabla', 'Title': 'Título', 'Chart type': 'Tipo de gráfico', 'Bar': 'Barras', 'Line': 'Líneas',
  'Area': 'Área', 'Pie': 'Circular', 'Stacked bar': 'Barras apiladas', 'Donut': 'Anillo', 'Scatter': 'Dispersión',
  'Add chart': 'Añadir gráfico', 'Choices, separated by commas': 'Opciones separadas por comas',
  'Add drop-down': 'Añadir lista', 'Undo saved edit': 'Deshacer el cambio guardado', 'File details': 'Detalles del archivo',
  'The action could not be completed.': 'No se pudo completar la acción.',
};

export function sheetMenuCopy(locale: string | undefined, message: string) {
  return locale?.split('-')[0] === 'es' ? spanish[message] ?? message : message;
}
