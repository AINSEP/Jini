export const spreadsheetFragment = `<section class="jini-office-spreadsheets" aria-label="Spreadsheets" data-office="true">
  <div data-menu></div>
  <header class="jini-office-spreadsheets__header">
    <h2 data-title>Spreadsheets</h2>
    <div class="jini-office-spreadsheets__actions">
      <button type="button" data-action="ask">Ask AI</button>
      <button type="button" data-action="pick">Open file</button>
      <details class="jini-office-spreadsheets__menu">
        <summary data-label="export">Export spreadsheet</summary>
        <button type="button" data-action="xlsx">Export XLSX</button>
        <button type="button" data-action="csv">Export active tab as CSV</button>
      </details>
    </div>
  </header>
  <p class="jini-office-spreadsheets__message" role="status"></p>
  <p class="jini-office-spreadsheets__notice" data-layout-notice role="note" hidden></p>
  <p class="jini-office-spreadsheets__notice" data-export-notice role="note" hidden></p>
  <div class="jini-office-spreadsheets__review" data-review hidden>
    <span data-pending></span>
    <button type="button" data-action="accept">Accept suggestions</button>
    <button type="button" data-action="undo">Undo</button>
  </div>
  <div data-unsaved hidden>
    <p></p>
    <ul></ul>
    <button type="button" data-action="dismiss">Dismiss</button>
  </div>
  <div class="jini-office-spreadsheets__grid" data-grid aria-label="Spreadsheet grid" hidden></div>
  <div class="jini-office-spreadsheets__preview" data-preview></div>
  <div class="jini-office-spreadsheets__charts" data-charts></div>
  <button type="button" data-action="retry" hidden>Retry saving spreadsheet</button>
  <button type="button" data-action="latest" hidden>Load latest version</button>
</section>`;
