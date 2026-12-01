/**
 * Retired HOME storage web app. The Worker owns SQLite application state and scheduling.
 * The separate SCHOOL Apps Script reads Docs and Sheets on request from the Worker relay.
 */
function doGet() { return sccRetiredResponse_(); }
function doPost() { return sccRetiredResponse_(); }
function sccRetiredResponse_() {
  return ContentService.createTextOutput(JSON.stringify({ok: false, code: 'LEGACY_OPERATION_RETIRED'}))
    .setMimeType(ContentService.MimeType.JSON);
}
