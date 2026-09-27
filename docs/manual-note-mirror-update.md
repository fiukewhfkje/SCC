# Manual Apps Script follow-up

This fixes the pending Google mirror delivery for the already-cleared Bio 7.3 note. SQLite already has the correct empty note and remains authoritative.

1. Open the **HOME SCC Lite Apps Script project** that receives the Worker's manual-state mirror (not the SCHOOL read-only bridge or Quick Capture project).
2. In its main code file, find `function sccApplySqliteManualNoteState_`. Replace **only that function** with the following copyable block, then save. Leave all other code and Script Properties unchanged.
3. Choose **Deploy → Manage deployments → Edit** the existing HOME web-app deployment → **New version** → **Deploy**. Preserve its deployment ID/URL, execute-as identity and access settings. Do not create a separate deployment or run setup/reset functions.
4. The existing failed outbox entry will retry automatically. SCC diagnostics should recover after successful delivery. If it remains degraded, ask Codex to check the outbox; do not restore the old note or repeat the completion writes.

```javascript
function sccApplySqliteManualNoteState_(spreadsheet, state) {
  var identity = sccParseSourceRef_(state.source_ref);
  // An empty string is an explicit canonical note deletion, not a missing payload.
  if (typeof state.note !== 'string' || state.note.length > SCC_LITE.MAX_MANUAL_NOTE_CHARS) {
    throw new Error('SQLite ManualNote state is invalid.');
  }
  var note = state.note;
  var sheetName = identity.owner === 'HOME' ? 'HomeSourceCache' : 'SchoolSourceCache';
  var header = SCC_LITE.HEADERS[sheetName];
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw new Error('Missing required sheet: ' + sheetName + '.');
  sccAssertHeader_(sheet, header);
  var matches = [];
  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    sheet.getRange(2, 1, lastRow - 1, 3).getValues().forEach(function(row, index) {
      if (String(row[0] || '').trim() === identity.section_id &&
          sccDateKeyFromValue_(row[2]) === identity.date) matches.push(index + 2);
    });
  }
  if (matches.length !== 1) throw new Error('SQLite ManualNote source_ref is not unique.');
  sheet.getRange(matches[0], header.indexOf('ManualNote') + 1, 1, 1)
    .setValue(sccSheetInputValue_(note));
}
```

Separately, refresh Muse's connector schema from the existing `/agent/openapi.json` URL so it discovers `acknowledge_today_assessment`. Keep the current credential and User-Agent. The server, REST and MCP contracts are deployed and tested; Muse's actual consumer execution was not exercised from this workspace.
