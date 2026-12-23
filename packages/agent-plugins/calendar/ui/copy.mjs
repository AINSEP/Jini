// Every text the page shows. Upper-case keys are the codes a calendar tool can refuse with.
const en = {
  CHANGED: 'This event changed. Refresh the calendar before editing it again.',
  EVENT_MISMATCH: 'This event no longer matches what is shown. Refresh the calendar and try again.',
  NOT_FOUND: 'This event no longer exists. Refresh the calendar.',
  INVALID_SPAN: 'Choose an end after the start.',
  TIME_GAP: 'That time is skipped by a clock change. Choose a different time.',
  TIME_AMBIGUOUS: 'That time occurs twice. Choose a different time.',
  INVALID_TITLE: 'Enter an event title.',
  unavailable: 'Calendar unavailable. Please try again.',
  empty: 'No events in this range.',
  loading: 'Loading events…',
  limit: 'Showing the first 200 events. Choose a shorter range to see more.',
  more: (count) => `+${count} more`,
  hostFailure: (reason) => `Some events could not be loaded: ${reason}`,
  hostTimeout: (seconds) => `the host did not answer within ${seconds} seconds`,
  calendar: 'Calendar',
  legend: (timeZone) => `Workspace calendar · ${timeZone}`,
  view: 'View',
  list: 'list',
  today: 'Today',
  addButton: '+ New event',
  previousDay: 'Previous day',
  previousWeek: 'Previous week',
  previousMonth: 'Previous month',
  nextDay: 'Next day',
  nextWeek: 'Next week',
  nextMonth: 'Next month',
  addEventOn: (date) => `Add event on ${date}`,
  allDay: 'All day',
  resize: 'Drag to change end day',
  dragged: 'Calendar event',
  newEvent: 'New event',
  editEvent: 'Edit event',
  editOccurrence: 'Edit occurrence',
  editSeries: 'Edit series',
  title: 'Title',
  start: 'Start',
  end: 'End (exclusive)',
  location: 'Location',
  notes: 'Notes',
  save: 'Save',
  cancel: 'Cancel',
  edit: 'Edit',
  delete: 'Delete',
  close: 'Close',
  cancelOccurrence: 'Cancel this occurrence',
  deleteSeries: 'Permanently delete whole series',
  deleteEvent: 'Permanently delete event',
  applyTo: 'Apply change to',
  occurrence: 'This occurrence',
  series: 'Whole series',
};

const es = {
  CHANGED: 'Este evento ha cambiado. Actualiza el calendario antes de volver a editarlo.',
  EVENT_MISMATCH: 'Este evento ya no coincide con lo que se muestra. Actualiza el calendario e inténtalo de nuevo.',
  NOT_FOUND: 'Este evento ya no existe. Actualiza el calendario.',
  INVALID_SPAN: 'Elige un final posterior al inicio.',
  TIME_GAP: 'Esa hora no existe por el cambio de hora. Elige otra.',
  TIME_AMBIGUOUS: 'Esa hora ocurre dos veces. Elige otra.',
  INVALID_TITLE: 'Escribe un título para el evento.',
  unavailable: 'El calendario no está disponible. Inténtalo de nuevo.',
  empty: 'No hay eventos en este periodo.',
  loading: 'Cargando eventos…',
  limit: 'Se muestran los primeros 200 eventos. Elige un periodo más corto para ver más.',
  more: (count) => `+${count} más`,
  hostFailure: (reason) => `No se pudieron cargar algunos eventos: ${reason}`,
  hostTimeout: (seconds) => `la aplicación no respondió en ${seconds} segundos`,
  calendar: 'Calendario',
  legend: (timeZone) => `Calendario del espacio de trabajo · ${timeZone}`,
  view: 'Vista',
  list: 'lista',
  today: 'Hoy',
  addButton: '+ Nuevo evento',
  previousDay: 'Día anterior',
  previousWeek: 'Semana anterior',
  previousMonth: 'Mes anterior',
  nextDay: 'Día siguiente',
  nextWeek: 'Semana siguiente',
  nextMonth: 'Mes siguiente',
  addEventOn: (date) => `Añadir evento el ${date}`,
  allDay: 'Todo el día',
  resize: 'Arrastra para cambiar el último día',
  dragged: 'Evento del calendario',
  newEvent: 'Nuevo evento',
  editEvent: 'Editar evento',
  editOccurrence: 'Editar esta repetición',
  editSeries: 'Editar la serie',
  title: 'Título',
  start: 'Inicio',
  end: 'Fin (no incluido)',
  location: 'Lugar',
  notes: 'Notas',
  save: 'Guardar',
  cancel: 'Cancelar',
  edit: 'Editar',
  delete: 'Eliminar',
  close: 'Cerrar',
  cancelOccurrence: 'Cancelar esta repetición',
  deleteSeries: 'Eliminar definitivamente toda la serie',
  deleteEvent: 'Eliminar definitivamente el evento',
  applyTo: 'Aplicar el cambio a',
  occurrence: 'Solo esta repetición',
  series: 'Toda la serie',
};

const languages = { en, es };

/**
 * The page's texts in the display language, or English, with the host's replacements on top. `clock`
 * writes the time of a wall-clock string the way the display language does.
 */
export function calendarText(locale, replacements) {
  const language = String(locale ?? '').split('-')[0].toLowerCase();
  const table = Object.hasOwn(languages, language) ? languages[language] : en;
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: 'UTC' });
  const clock = (wall) => time.format(Date.UTC(2000, 0, 1, wall.slice(11, 13), wall.slice(14, 16)));
  return { ...table, clock, ...replacements };
}

export function refusal({ code }, text = en) {
  return Object.hasOwn(text, code) ? text[code] : text.unavailable;
}
