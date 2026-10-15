/** Retired HOME storage web app. All application authority lives in SQLite. */
function doGet() { return sccRetiredResponse_(); }
function doPost() { return sccRetiredResponse_(); }
function sccRetiredResponse_() {
  return ContentService.createTextOutput(JSON.stringify({ok: false, code: 'LEGACY_OPERATION_RETIRED'}))
    .setMimeType(ContentService.MimeType.JSON);
}
