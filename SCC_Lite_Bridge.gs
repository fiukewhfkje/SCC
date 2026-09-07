/**
 * SCC Lite Bridge — SCHOOL-account Apps Script.
 *
 * This project follows SCHOOL-owned SourceTargets and owns only
 * SchoolSourceCache. It has no Schoology credentials and never writes
 * HomeSourceCache, ManualDone, Courses, or legacy tabs. The additive
 * college LMS model is HOME-owned; this bridge records only its compatible
 * contract marker while preserving the evidence tables in place.
 */

var SCC_LITE_BRIDGE = Object.freeze({
  SPREADSHEET_ID: '1tVBfoxVF-E8_EyyHeJdhFIbkjHeZ7AE8W0DA4seLS9Q',
  COLLECTOR_URL: 'https://scc-mcp.example.workers.dev/internal/school-source-collector',
  TIMEZONE: 'America/New_York',
  LOCK_WAIT_MS: 5000,
  MAX_RUNTIME_MS: 315000,
  COMMIT_RESERVE_MS: 30000,
  MAX_CONTENT_CHARS: 49000,
  LMS_CONTRACT_VERSION: 2,
  HEALTH_ROW_MARKER: '__SCC_SOURCE_HEALTH_V1__',
  HEADERS: {
    SourceTargets: [
      'enabled', 'section_id', 'course_name', 'owner', 'source_type',
      'source_title', 'source_url'
    ],
    SchoolSourceCache: [
      'section_id', 'course_name', 'date', 'source_title', 'source_url',
      'text', 'last_success_at', 'ManualNote'
    ]
  }
});


/** Creates the compatibility cache and installs the outbound SCHOOL collector. */
function setupSccLiteBridge() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCC_LITE_BRIDGE.LOCK_WAIT_MS)) {
    throw new Error('SCC Lite Bridge setup is already running.');
  }
  try {
    var spreadsheet = bridgeOpenSpreadsheet_();
    bridgeEnsureWorkbook_(spreadsheet);
    ScriptApp.getProjectTriggers().forEach(function(trigger) {
      var handler = trigger.getHandlerFunction();
      if (handler === 'syncSccLiteBridge' || handler === 'syncRestrictedSources' ||
          handler === 'collectSccLiteSchoolSources') {
        ScriptApp.deleteTrigger(trigger);
      }
    });
    ScriptApp.newTrigger('collectSccLiteSchoolSources')
      .timeBased()
      .everyMinutes(10)
      .create();
  } finally {
    lock.releaseLock();
  }
}


/** Time-triggered SCHOOL reader; all network traffic flows Apps Script to Worker. */
function collectSccLiteSchoolSources() {
  var secret = PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET');
  if (!secret) throw new Error('SCHOOL collector authentication is not configured.');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCC_LITE_BRIDGE.LOCK_WAIT_MS)) return {ok: true, status: 'SKIPPED_LOCK'};
  try {
    var targetResult = bridgeWorkerRequest_({action: 'targets', contract_version: 1}, secret);
    var targets = Array.isArray(targetResult.targets) ? targetResult.targets : [];
    var results = [];
    var errors = [];
    targets.forEach(function(target) {
      try {
        var payload = bridgeCollectSource_(target);
        var result = bridgeWorkerRequest_({
          action: 'ingest', contract_version: 1, target: target, payload: payload
        }, secret);
        results.push({source_id: String(target.source_id || ''), status: String(result.status || '')});
      } catch (error) {
        errors.push(String(target.source_id || 'unknown') + ': ' + bridgeSanitizeError_(error));
      }
    });
    if (errors.length) throw new Error(errors.slice(0, 8).join(' | '));
    return {ok: true, status: targets.length ? 'COMPLETED' : 'NOT_DUE', results: results};
  } finally {
    lock.releaseLock();
  }
}


function bridgeWorkerRequest_(body, secret) {
  var response = UrlFetchApp.fetch(SCC_LITE_BRIDGE.COLLECTOR_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    headers: {Authorization: 'Bearer ' + secret},
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  var text = response.getContentText();
  var payload = null;
  try { payload = JSON.parse(text); } catch (ignored) {}
  if (code < 200 || code >= 300 || !payload || payload.ok !== true) {
    throw new Error('SCHOOL collector Worker returned HTTP ' + code +
      (payload && payload.code ? ' (' + String(payload.code).slice(0, 80) + ')' : '.'));
  }
  return payload;
}


/** Authenticated HTTP endpoint used by the Cloudflare 10-minute scheduler. */
function doPost(e) {
  var expected = PropertiesService
    .getScriptProperties()
    .getProperty('BRIDGE_SECRET');

  var body = JSON.parse(
    (e.postData && e.postData.contents) || '{}'
  );

  if (!expected || body.secret !== expected) {
    return bridgeJsonOutput_({
      ok: false,
      contract_version: 1,
      code: 'BRIDGE_AUTHENTICATION_FAILED'
    });
  }

  if (body.action === 'probe_auth') {
    return bridgeJsonOutput_({
      ok: true,
      contract_version: 1,
      probe: 'SCHOOL_BRIDGE_AUTHENTICATED'
    });
  }

  if (body.action !== 'collect_source') {
    return bridgeJsonOutput_({
      ok: false,
      contract_version: 1,
      code: 'UNSUPPORTED_ACTION',
      error: 'Use the collect_source or probe_auth action.'
    });
  }

  if (Number(body.contract_version) !== 1) {
    return bridgeJsonOutput_({
      ok: false,
      contract_version: 1,
      code: 'UNSUPPORTED_CONTRACT_VERSION',
      error: 'Unsupported collect_source contract version.'
    });
  }

  try {
    return bridgeJsonOutput_(bridgeCollectSource_(body.target || {}));
  } catch (error) {
    return bridgeJsonOutput_({
      ok: false,
      contract_version: 1,
      code: 'COLLECT_SOURCE_FAILED',
      error: bridgeSanitizeError_(error)
    });
  }
}


/** Permission/read-only endpoint; it never writes the SCC workbook or source files. */
function bridgeCollectSource_(target) {
  var sourceId = String(target.source_id || '');
  var sectionId = String(target.section_id || '');
  var fileId = String(target.file_id || '');
  var sourceType = String(target.source_type || '').toUpperCase();
  if (!sourceId || !sectionId || !/^[A-Za-z0-9_-]{5,200}$/.test(fileId) ||
      ['DOC', 'SHEET'].indexOf(sourceType) === -1) {
    throw new Error('Invalid collect_source target.');
  }
  var extracted = bridgeExtractSource_(fileId, sourceType);
  var items = (extracted.blocks || []).slice(0, 2000).map(function(block, index) {
    var cells = Array.isArray(block.cells) ? block.cells.slice(0, 200) : null;
    return {
      item_id: 'school-google:' + fileId + ':' + index,
      kind: cells ? 'GOOGLE_SHEET_ROW' : 'GOOGLE_DOC_BLOCK',
      content: cells ? {cells: cells} : {text: String(block.text || '')},
      source_order: [index],
      provider_metadata: {
        block_kind: String(block.kind || ''),
        anchor: String(block.anchor || ''),
        block_index: index,
        row_index: block.rowIndex == null ? null : Number(block.rowIndex),
        table_id: String(block.tableId || block.sheetName || ''),
        sheet_name: String(block.sheetName || '')
      }
    };
  }).filter(function(item) {
    return item.content.cells ? item.content.cells.length : item.content.text;
  });
  return {
    ok: true,
    contract_version: 1,
    items: items,
    provider_metadata: {
      file_id: fileId,
      title: String(extracted.title || ''),
      source_type: String(extracted.googleType || sourceType)
    }
  };
}


function bridgeJsonOutput_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}


/** Compatibility entrypoint for a trigger created by the previous bridge. */
function syncRestrictedSources() {
  throw new Error('Legacy SCHOOL synchronization is retired.');
}


/** Phase 8A tombstone for any trigger left behind by an older deployment. */
function syncSccLiteBridge() {
  throw new Error('Legacy SCHOOL synchronization is retired. Use the Worker collector scheduler.');
}


/** Legacy SCHOOL cache recovery retained outside normal trigger and HTTP paths. */
function bridgeRunLegacySchoolRecovery_() {
  var startedAtMs = Date.now();
  var attemptAt = new Date();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCC_LITE_BRIDGE.LOCK_WAIT_MS)) return;

  try {
    var spreadsheet = bridgeOpenSpreadsheet_();
    bridgeEnsureWorkbook_(spreadsheet);
    bridgeSetSystemValues_(spreadsheet, {
      school_cache_last_attempt: bridgeIso_(attemptAt),
      school_cache_status: 'RUNNING',
      school_cache_last_error: ''
    });

    var targets = bridgeReadObjects_(
      spreadsheet, 'SourceTargets', SCC_LITE_BRIDGE.HEADERS.SourceTargets
    ).filter(function(row) {
      return bridgeTruthy_(row.enabled) &&
        String(row.owner || '').toUpperCase() === 'SCHOOL' &&
        String(row.section_id || '') && String(row.source_url || '');
    });
    var oldRows = bridgeReadObjects_(
      spreadsheet, 'SchoolSourceCache', SCC_LITE_BRIDGE.HEADERS.SchoolSourceCache
    );
    var replacementsBySection = {};
    var successfulTargets = [];
    var errors = [];

    targets.forEach(function(target) {
      if (!bridgeHasRuntime_(startedAtMs)) {
        errors.push(String(target.course_name || target.section_id) + ': runtime cutoff');
        return;
      }
      try {
        var normalized = bridgeNormalizeGoogleUrl_(target.source_url);
        if (!normalized) throw new Error('Source URL was not a Google Workspace URL.');
        var candidate = {
          fileId: normalized.fileId,
          googleType: String(target.source_type || normalized.googleType || 'UNKNOWN').toUpperCase(),
          googleUrl: normalized.googleUrl,
          title: String(target.source_title || '')
        };
        var extracted = bridgeExtractSource_(candidate.fileId, candidate.googleType);
        var units = bridgeExtractStructuralUnits_(extracted, new Date());
        if (!units.length) throw new Error('SCHOOL source contained no dated source units.');
        var preparedRows = [];
        units.forEach(function(unit) {
          if (!bridgeIsDateKey_(unit.date) || !String(unit.text || '').trim()) {
            throw new Error('Invalid dated SCHOOL source unit.');
          }
          preparedRows.push({
            section_id: String(target.section_id),
            course_name: String(target.course_name || ''),
            date: String(unit.date),
            source_title: String(extracted.title || candidate.title || ''),
            source_url: String(candidate.googleUrl || target.source_url || ''),
            text: bridgeCapContent_(unit.text),
            last_success_at: new Date()
          });
        });
        replacementsBySection[String(target.section_id)] = preparedRows;
        successfulTargets.push({
          section_id: String(target.section_id),
          source_type: extracted.googleType,
          source_title: extracted.title,
          source_url: candidate.googleUrl
        });
      } catch (error) {
        // No cache row is changed for this target when extraction fails.
        errors.push(String(target.course_name || target.section_id) + ': ' + bridgeSanitizeError_(error));
      }
    });

    if (!bridgeHasRuntime_(startedAtMs)) {
      var cutoff = {
        school_cache_last_attempt: bridgeIso_(attemptAt),
        school_cache_status: successfulTargets.length ? 'PARTIAL' : 'ERROR',
        school_cache_last_error: 'Runtime cutoff before safe commit.'
      };
      bridgeSetSystemValues_(spreadsheet, cutoff);
      try { bridgePersistHealthState_(spreadsheet, cutoff); } catch (ignored) {}
      return;
    }

    if (successfulTargets.length) {
      var cacheRows = oldRows;
      Object.keys(replacementsBySection).forEach(function(sectionId) {
        cacheRows = bridgeBuildSectionSnapshot_(cacheRows, sectionId, replacementsBySection[sectionId]);
      });
      cacheRows.sort(function(left, right) {
        return String(left.section_id).localeCompare(String(right.section_id)) || String(left.date).localeCompare(String(right.date));
      });
      bridgeWriteRows_(spreadsheet.getSheetByName('SchoolSourceCache'), SCC_LITE_BRIDGE.HEADERS.SchoolSourceCache,
        cacheRows.map(function(row) { return bridgeObjectToRow_(row, SCC_LITE_BRIDGE.HEADERS.SchoolSourceCache); }));
    }

    var status = errors.length ? (successfulTargets.length ? 'PARTIAL' : 'ERROR') :
      (successfulTargets.length ? 'OK' : 'NO_SCHOOL_SOURCES');
    var schoolHealth = {
      school_cache_last_attempt: bridgeIso_(attemptAt),
      school_cache_status: status,
      school_cache_last_error: errors.slice(0, 8).join(' | ').slice(0, 700)
    };
    bridgeSetSystemValues_(spreadsheet, {
      school_cache_status: schoolHealth.school_cache_status,
      school_cache_last_error: schoolHealth.school_cache_last_error,
      school_cache_source_count: successfulTargets.length,
      school_lms_bridge_contract_version: SCC_LITE_BRIDGE.LMS_CONTRACT_VERSION
    });
    if (successfulTargets.length) bridgeSetSystemValues_(spreadsheet, {school_cache_last_success: bridgeIso_(new Date())});
    bridgePersistHealthState_(spreadsheet, schoolHealth);
  } catch (error) {
    var failedSpreadsheet = bridgeOpenSpreadsheet_();
    var failed = {
      school_cache_last_attempt: bridgeIso_(attemptAt),
      school_cache_status: 'ERROR',
      school_cache_last_error: bridgeSanitizeError_(error)
    };
    bridgeSetSystemValues_(failedSpreadsheet, failed);
    try { bridgePersistHealthState_(failedSpreadsheet, failed); } catch (ignored) {}
  } finally {
    lock.releaseLock();
  }
}


function bridgeExtractSource_(fileId, requestedType) {
  var types = requestedType && requestedType !== 'UNKNOWN' ? [requestedType] : ['DOC', 'SHEET', 'SLIDES'];
  var lastError = null;
  for (var index = 0; index < types.length; index += 1) {
    try {
      if (types[index] === 'DOC') return bridgeExtractDocument_(fileId);
      if (types[index] === 'SHEET') return bridgeExtractSheet_(fileId);
      if (types[index] === 'SLIDES') return bridgeExtractSlides_(fileId);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Unsupported Google Workspace source type.');
}


function bridgeExtractDocument_(fileId) {
  var document = DocumentApp.openById(fileId);
  var blocks = [];
  var tabs = document.getTabs && document.getTabs();
  if (tabs && tabs.length) tabs.forEach(function(tab) { bridgeReadDocumentTab_(tab, [], blocks); });
  else bridgeReadDocumentContainer_(document.getBody(), blocks);
  return {googleType: 'DOC', title: document.getName(), blocks: blocks};
}


function bridgeReadDocumentTab_(tab, parentTitles, output) {
  var path = parentTitles.concat([tab.getTitle()]);
  bridgeReadDocumentContainer_(tab.asDocumentTab().getBody(), output, path.join(' / '));
  tab.getChildTabs().forEach(function(child) { bridgeReadDocumentTab_(child, path, output); });
}


function bridgeReadDocumentContainer_(container, output, tabLabel) {
  for (var index = 0; index < container.getNumChildren(); index += 1) {
    var child = container.getChild(index);
    var type = child.getType();
    if (type === DocumentApp.ElementType.TABLE) {
      var table = child.asTable();
      var tableId = String(tabLabel || 'root') + '|table|' + index + '|' + output.length;
      for (var rowIndex = 0; rowIndex < table.getNumRows(); rowIndex += 1) {
        var row = table.getRow(rowIndex);
        var cells = [];
        for (var cellIndex = 0; cellIndex < row.getNumCells(); cellIndex += 1) cells.push(row.getCell(cellIndex).getText());
        var rowText = cells.join('\t').trim();
        output.push({kind: 'DOC_TABLE_ROW', tableId: tableId, rowIndex: rowIndex,
          cells: cells, anchor: '', text: rowText});
      }
    } else if (type === DocumentApp.ElementType.PARAGRAPH || type === DocumentApp.ElementType.LIST_ITEM) {
      var paragraphText = child.asText ? child.asText().getText() : child.getText();
      if (paragraphText && paragraphText.trim()) output.push({kind: 'DOC_PARAGRAPH', anchor: paragraphText, text: paragraphText});
    }
  }
}


function bridgeExtractSheet_(fileId) {
  var spreadsheet = SpreadsheetApp.openById(fileId);
  var blocks = [];
  spreadsheet.getSheets().forEach(function(sheet) {
    var lastRow = sheet.getLastRow();
    var lastColumn = sheet.getLastColumn();
    if (!lastRow || !lastColumn) return;
    var values = sheet.getRange(1, 1, lastRow, lastColumn).getValues();
    var display = sheet.getRange(1, 1, lastRow, lastColumn).getDisplayValues();
    for (var rowIndex = 0; rowIndex < display.length; rowIndex += 1) {
      var cells = display[rowIndex].slice();
      while (cells.length && cells[cells.length - 1] === '') cells.pop();
      if (!cells.length) continue;
      var anchor = '';
      for (var cellIndex = 0; cellIndex < Math.min(3, cells.length); cellIndex += 1) {
        var valueDate = bridgeDateKeyFromValue_(values[rowIndex][cellIndex]);
        if (valueDate) { anchor = valueDate; break; }
        if (!anchor && cells[cellIndex]) anchor = cells[cellIndex];
      }
      blocks.push({kind: 'SHEET_ROW', sheetName: sheet.getName(), cells: cells,
        valueDates: values[rowIndex].map(bridgeDateKeyFromValue_), anchor: anchor,
        text: '[Sheet: ' + sheet.getName() + ']\n' + cells.join('\t')});
    }
  });
  return {googleType: 'SHEET', title: spreadsheet.getName(), blocks: blocks};
}


function bridgeExtractSlides_(fileId) {
  var presentation = SlidesApp.openById(fileId);
  var blocks = [];
  presentation.getSlides().forEach(function(slide, index) {
    var text = [];
    slide.getPageElements().forEach(function(element) { bridgeReadSlideElement_(element, text); });
    var combined = text.join('\n').trim();
    if (combined) blocks.push({kind: 'SLIDE', anchor: text[0] || '', text: '[Slide ' + (index + 1) + ']\n' + combined});
  });
  return {googleType: 'SLIDES', title: presentation.getName(), blocks: blocks};
}


function bridgeReadSlideElement_(element, output) {
  var type = element.getPageElementType();
  if (type === SlidesApp.PageElementType.SHAPE) {
    var shapeText = element.asShape().getText().asString();
    if (shapeText) output.push(shapeText);
  } else if (type === SlidesApp.PageElementType.TABLE) {
    var table = element.asTable();
    for (var row = 0; row < table.getNumRows(); row += 1) {
      var cells = [];
      for (var column = 0; column < table.getNumColumns(); column += 1) cells.push(table.getCell(row, column).getText().asString());
      output.push(cells.join('\t'));
    }
  } else if (type === SlidesApp.PageElementType.GROUP) {
    element.asGroup().getChildren().forEach(function(child) { bridgeReadSlideElement_(child, output); });
  }
}


function bridgeExtractStructuralUnits_(extracted, now) {
  var type = String(extracted && extracted.googleType || '').toUpperCase();
  var blocks = extracted && extracted.blocks || [];
  if (type === 'SHEET') return bridgeRequireStructuralUnits_(bridgeExtractSpreadsheetUnits_(blocks, now), 'spreadsheet rows');
  if (type === 'DOC') {
    var calendar = bridgeExtractCalendarGridUnits_(blocks, now);
    if (calendar.recognized) return bridgeRequireStructuralUnits_(calendar.units, 'calendar grid');
    var table = bridgeExtractRowTableUnits_(blocks, now);
    if (table.recognized) return bridgeRequireStructuralUnits_(table.units, 'row-per-date table');
    return bridgeRequireStructuralUnits_(bridgeExtractDatedUnits_(blocks, now), 'explicitly dated document units');
  }
  if (type === 'SLIDES') return bridgeRequireStructuralUnits_(bridgeExtractDatedUnits_(blocks, now), 'dated slides');
  throw new Error('Unsupported source structure or Google source type.');
}


function bridgeRequireStructuralUnits_(units, label) {
  if (!units || !units.length) throw new Error('Unsupported or ambiguous ' + label + '; retained the previous snapshot.');
  return units;
}


function bridgeExtractDatedUnits_(blocks, now) {
  var units = [];
  (blocks || []).forEach(function(block) {
    var dateKey = bridgeParseAnchorDate_(block.anchor, now);
    var text = bridgeStructuralText_(block.text);
    if (dateKey && text) units.push({date: dateKey, text: text});
  });
  return bridgeCombineDatedUnits_(units);
}


function bridgeExtractSpreadsheetUnits_(blocks, now) {
  var units = [];
  var groups = {};
  (blocks || []).forEach(function(block) {
    if (block.kind && block.kind !== 'SHEET_ROW') return;
    var key = String(block.sheetName || 'sheet');
    if (!groups[key]) groups[key] = [];
    groups[key].push(block);
  });
  Object.keys(groups).forEach(function(key) {
    var rows = groups[key];
    var column = bridgeDetectSpreadsheetDateColumn_(rows, now);
    if (column === null) return;
    rows.forEach(function(row) {
      var dateKey = bridgeSpreadsheetCellDate_(row, column, now);
      var text = bridgeStructuralText_(row.text);
      if (dateKey && text) units.push({date: dateKey, text: text});
    });
  });
  return bridgeCombineDatedUnits_(units);
}


function bridgeDetectSpreadsheetDateColumn_(rows, now) {
  var width = (rows || []).reduce(function(maximum, row) {
    return Math.max(maximum, (row.cells || []).length, (row.valueDates || []).length);
  }, 0);
  for (var rowIndex = 0; rowIndex < Math.min(8, rows.length); rowIndex += 1) {
    for (var column = 0; column < width; column += 1) {
      if (!/^date(?:\b|\s|\/|$)/i.test(String((rows[rowIndex].cells || [])[column] || '').trim())) continue;
      if (rows.slice(rowIndex + 1).some(function(row) { return bridgeSpreadsheetCellDate_(row, column, now); })) return column;
    }
  }
  var best = null;
  for (var candidate = 0; candidate < width; candidate += 1) {
    var nonempty = 0;
    var dates = 0;
    rows.forEach(function(row) {
      var display = String((row.cells || [])[candidate] || '').trim();
      var typed = String((row.valueDates || [])[candidate] || '').trim();
      if (!display && !typed) return;
      nonempty += 1;
      if (bridgeSpreadsheetCellDate_(row, candidate, now)) dates += 1;
    });
    if (dates >= 2 && dates / nonempty >= 0.6 && (!best || dates > best.dates)) best = {column: candidate, dates: dates};
  }
  return best ? best.column : null;
}


function bridgeSpreadsheetCellDate_(row, column, now) {
  return String((row.valueDates || [])[column] || '') ||
    bridgeParseAnchorDate_((row.cells || [])[column], now);
}


function bridgeDocumentTables_(blocks) {
  var tables = [];
  var byId = {};
  var monthContext = null;
  (blocks || []).forEach(function(block) {
    var heading = bridgeMonthHeadingFromBlock_(block);
    if (heading) monthContext = heading;
    if (block.kind !== 'DOC_TABLE_ROW' || !block.tableId) return;
    if (!byId[block.tableId]) {
      byId[block.tableId] = {rows: []};
      tables.push(byId[block.tableId]);
    }
    byId[block.tableId].rows.push({cells: (block.cells || []).map(String), text: String(block.text || ''),
      monthContext: monthContext ? {month: monthContext.month, year: monthContext.year} : null,
      isMonthHeading: Boolean(heading)});
  });
  return tables;
}


function bridgeMonthHeadingFromBlock_(block) {
  var values = block && block.cells ? block.cells : [block && block.text];
  var result = null;
  (values || []).some(function(value) {
    var match = String(value || '').trim().match(/^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})$/i);
    if (!match) return false;
    result = {month: bridgeMonthNumber_(match[1]), year: Number(match[2])};
    return true;
  });
  return result;
}


function bridgeExtractCalendarGridUnits_(blocks, now) {
  var tables = bridgeDocumentTables_(blocks);
  var recognized = tables.some(function(table) { return bridgeCalendarHeaderIndex_(table.rows) >= 0; });
  if (!recognized) return {recognized: false, units: []};
  var units = [];
  var seenMonth = {};
  tables.forEach(function(table) {
    var headerIndex = bridgeCalendarHeaderIndex_(table.rows);
    if (headerIndex < 0 && !table.rows.some(function(row) { return row.monthContext; })) return;
    for (var rowIndex = headerIndex >= 0 ? headerIndex + 1 : 0; rowIndex < table.rows.length; rowIndex += 1) {
      var row = table.rows[rowIndex];
      if (!row.monthContext || row.isMonthHeading || bridgeIsCalendarHeaderRow_(row)) continue;
      var monthKey = row.monthContext.year + '-' + row.monthContext.month;
      var parsedCells = bridgeParseCalendarDateRow_(row.cells, row.monthContext, now, !seenMonth[monthKey]);
      if (!parsedCells) continue;
      var nextRow = rowIndex + 1 < table.rows.length ? table.rows[rowIndex + 1] : null;
      var hasContentRow = nextRow && !nextRow.isMonthHeading && !bridgeIsCalendarHeaderRow_(nextRow);
      parsedCells.forEach(function(parsed, column) {
        if (!parsed) return;
        var pieces = [String(row.cells[column] || '').trim()];
        if (hasContentRow) pieces.push(String(nextRow.cells[column] || '').trim());
        var text = bridgeStructuralText_(pieces.filter(Boolean).join('\n'));
        if (text) units.push({date: parsed.date, text: text});
      });
      seenMonth[monthKey] = true;
      if (hasContentRow) rowIndex += 1;
    }
  });
  return {recognized: recognized, units: bridgeCombineDatedUnits_(units)};
}


function bridgeCalendarHeaderIndex_(rows) {
  var found = -1;
  (rows || []).some(function(row, index) {
    if (!bridgeIsCalendarHeaderRow_(row)) return false;
    found = index;
    return true;
  });
  return found;
}


function bridgeIsCalendarHeaderRow_(row) {
  return Boolean(row && row.cells && row.cells.filter(function(cell) {
    return /^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)$/i.test(String(cell || '').trim());
  }).length >= 3);
}


function bridgeParseCalendarDateRow_(cells, context, now, firstRowForMonth) {
  var tokens = (cells || []).map(bridgeCalendarCellToken_);
  var present = tokens.filter(Boolean);
  if (!context || present.length < 2) return null;
  var rollover = -1;
  for (var index = 1; index < present.length; index += 1) {
    if (present[index].day < present[index - 1].day) {
      if (rollover !== -1 || present[index - 1].day < 27 || present[index].day > 7) return null;
      rollover = index;
    }
  }
  var previousMonth = bridgeShiftCalendarMonth_(context.month, context.year, -1);
  var nextMonth = bridgeShiftCalendarMonth_(context.month, context.year, 1);
  var firstSpill = firstRowForMonth;
  if (rollover !== -1) present.forEach(function(token, tokenIndex) {
    if (!token.month) return;
    if (tokenIndex < rollover && token.month === context.month) firstSpill = false;
    if (tokenIndex < rollover && token.month === previousMonth.month) firstSpill = true;
    if (tokenIndex >= rollover && token.month === context.month) firstSpill = true;
    if (tokenIndex >= rollover && token.month === nextMonth.month) firstSpill = false;
  });
  var resolved = [];
  present.forEach(function(token, tokenIndex) {
    var assigned = {month: context.month, year: context.year};
    if (rollover !== -1) {
      if (firstSpill && tokenIndex < rollover) assigned = previousMonth;
      if (!firstSpill && tokenIndex >= rollover) assigned = nextMonth;
    }
    if (token.month) {
      assigned = {month: token.month, year: token.year || bridgeRelativeCalendarYear_(token.month, context.month, context.year, now)};
    } else if (tokenIndex && rollover === -1 &&
        (resolved[tokenIndex - 1].month !== context.month || resolved[tokenIndex - 1].year !== context.year)) {
      assigned = {month: resolved[tokenIndex - 1].month, year: resolved[tokenIndex - 1].year};
    }
    var date = bridgeAnchorDateKey_(assigned.year, assigned.month, token.day);
    if (!date) return;
    resolved.push({date: date, month: assigned.month, year: assigned.year, explicitMonth: Boolean(token.month)});
  });
  if (resolved.length !== present.length) return null;
  for (var dateIndex = 1; dateIndex < resolved.length; dateIndex += 1) {
    if (bridgeDaySpan_(resolved[dateIndex - 1].date, resolved[dateIndex].date) !== 1) return null;
  }
  var resolvedIndex = 0;
  return tokens.map(function(token) { return token ? resolved[resolvedIndex++] : null; });
}


function bridgeCalendarCellToken_(value) {
  var text = String(value || '').trim();
  if (!text) return null;
  var named = text.match(/^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:,?\s+(20\d{2}))?(?:\s*[-–—]\s*.*)?$/i);
  if (named) {
    return Number(named[2]) <= 31 ? {day: Number(named[2]), month: bridgeMonthNumber_(named[1]), year: named[3] ? Number(named[3]) : null} : null;
  }
  var numeric = text.match(/^(\d{1,2})[\/-](\d{1,2})(?:[\/-](20\d{2}|\d{2}))?(?:\s*[-–—]\s*.*)?$/);
  if (numeric) {
    var numericYear = numeric[3] ? Number(numeric[3]) : null;
    if (numericYear && numericYear < 100) numericYear += 2000;
    return Number(numeric[2]) <= 31 ? {day: Number(numeric[2]), month: Number(numeric[1]), year: numericYear} : null;
  }
  var plain = text.match(/^(\d{1,2})(?:\s*[-–—]\s*.*)?$/);
  return plain && Number(plain[1]) <= 31 ? {day: Number(plain[1]), month: null, year: null} : null;
}


function bridgeShiftCalendarMonth_(month, year, delta) {
  var shifted = new Date(Date.UTC(Number(year), Number(month) - 1 + Number(delta), 1, 17, 0, 0));
  return {month: shifted.getUTCMonth() + 1, year: shifted.getUTCFullYear()};
}


function bridgeRelativeCalendarYear_(month, contextMonth, contextYear, now) {
  if (!contextMonth || !contextYear) return bridgeAnchorYear_(month, now);
  if (month <= 3 && contextMonth >= 10) return Number(contextYear) + 1;
  if (month >= 10 && contextMonth <= 3) return Number(contextYear) - 1;
  return Number(contextYear);
}


function bridgeExtractRowTableUnits_(blocks, now) {
  var recognized = false;
  var units = [];
  bridgeDocumentTables_(blocks).forEach(function(table) {
    var dateColumn = bridgeDetectDateColumn_(table.rows, now);
    if (!dateColumn) return;
    recognized = true;
    table.rows.slice(dateColumn.startRow).forEach(function(row) {
      var dateKey = bridgeParseAnchorDate_(row.cells[dateColumn.column], now);
      var text = bridgeStructuralText_(row.text || row.cells.join('\t'));
      if (dateKey && text) units.push({date: dateKey, text: text});
    });
  });
  return {recognized: recognized, units: bridgeCombineDatedUnits_(units)};
}


function bridgeDetectDateColumn_(rows, now) {
  if (!rows || !rows.length) return null;
  for (var rowIndex = 0; rowIndex < Math.min(5, rows.length); rowIndex += 1) {
    for (var column = 0; column < rows[rowIndex].cells.length; column += 1) {
      if (!/^date(?:\b|\s|\/|$)/i.test(String(rows[rowIndex].cells[column] || '').trim())) continue;
      var explicitCount = rows.slice(rowIndex + 1).filter(function(row) {
        return bridgeParseAnchorDate_(row.cells[column], now);
      }).length;
      if (explicitCount) return {column: column, startRow: rowIndex + 1};
    }
  }
  var width = rows.reduce(function(maximum, row) { return Math.max(maximum, row.cells.length); }, 0);
  var best = null;
  for (var candidate = 0; candidate < width; candidate += 1) {
    var nonempty = 0;
    var dates = 0;
    rows.forEach(function(row) {
      var value = String(row.cells[candidate] || '').trim();
      if (!value) return;
      nonempty += 1;
      if (bridgeParseAnchorDate_(value, now)) dates += 1;
    });
    if (dates >= 2 && dates / nonempty >= 0.6 && (!best || dates > best.dates)) best = {column: candidate, startRow: 0, dates: dates};
  }
  return best;
}


function bridgeCombineDatedUnits_(units) {
  var byDate = {};
  (units || []).forEach(function(unit) {
    if (!unit.date || !unit.text) return;
    if (!byDate[unit.date]) byDate[unit.date] = [];
    if (byDate[unit.date].indexOf(unit.text) === -1) byDate[unit.date].push(unit.text);
  });
  return Object.keys(byDate).sort().map(function(dateKey) {
    return {date: dateKey, text: bridgeCapContent_(byDate[dateKey].join('\n'))};
  });
}


function bridgeStructuralText_(value) { return String(value || '').replace(/[ \t]+/g, ' ').trim(); }


function bridgeMonthNumber_(value) {
  var prefix = String(value || '').trim().slice(0, 3).toLowerCase();
  return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(prefix) + 1;
}


function bridgeParseAnchorDate_(value, now) {
  if (Object.prototype.toString.call(value) === '[object Date]') return isNaN(value.getTime()) ? '' : bridgeDateKeyFromValue_(value);
  var text = String(value || '').trim();
  if (!text) return '';
  var iso = text.match(/^(20\d{2})[-\/](\d{1,2})[-\/](\d{1,2})(?:\b|\D)/);
  if (iso) return bridgeAnchorDateKey_(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  var monthNames = 'January|February|March|April|May|June|July|August|September|October|November|December';
  var weekday = '(?:Monday|Mon|Tuesday|Tue|Tues|Tu|Wednesday|Wed|W|Thursday|Thu|Thur|Th|Friday|Fri|F|Saturday|Sat|Sunday|Sun)';
  var month = text.match(new RegExp('^(?:' + weekday + ',?\\s+)?(' + monthNames + ')\\s+(\\d{1,2})(?!\\d)(?:,?\\s+(20\\d{2}))?', 'i'));
  if (month) {
    var monthNumber = 'january february march april may june july august september october november december'.split(' ').indexOf(month[1].toLowerCase()) + 1;
    return bridgeAnchorDateKey_(month[3] ? Number(month[3]) : bridgeAnchorYear_(monthNumber, now), monthNumber, Number(month[2]));
  }
  var numeric = text.match(new RegExp('^(?:' + weekday + ',?\\s+)?(\\d{1,2})[\\/-](\\d{1,2})(?:[\\/-](20\\d{2}|\\d{2}))?(?=\\D|$)', 'i'));
  if (numeric) {
    var numericYear = numeric[3] ? Number(numeric[3]) : bridgeAnchorYear_(Number(numeric[1]), now);
    if (numericYear < 100) numericYear += 2000;
    return bridgeAnchorDateKey_(numericYear, Number(numeric[1]), Number(numeric[2]));
  }
  return '';
}


function bridgeAnchorYear_(month, now) {
  var currentYear = Number(Utilities.formatDate(now, SCC_LITE_BRIDGE.TIMEZONE, 'yyyy'));
  var currentMonth = Number(Utilities.formatDate(now, SCC_LITE_BRIDGE.TIMEZONE, 'M'));
  if (currentMonth >= 8 && month <= 6) return currentYear + 1;
  if (currentMonth <= 6 && month >= 8) return currentYear - 1;
  return currentYear;
}


function bridgeAnchorDateKey_(year, month, day) {
  var date = new Date(Date.UTC(year, month - 1, day, 17, 0, 0));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day ?
    Utilities.formatDate(date, SCC_LITE_BRIDGE.TIMEZONE, 'yyyy-MM-dd') : '';
}


function bridgeNormalizeGoogleUrl_(url) {
  var clean = String(url || '').replace(/&amp;/gi, '&');
  var match = clean.match(/^https?:\/\/docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]+)/i);
  if (match) {
    var map = {document: 'DOC', spreadsheets: 'SHEET', presentation: 'SLIDES'};
    var type = map[match[1].toLowerCase()];
    var segment = type === 'DOC' ? 'document' : (type === 'SHEET' ? 'spreadsheets' : 'presentation');
    return {fileId: match[2], googleType: type, googleUrl: 'https://docs.google.com/' + segment + '/d/' + match[2] + '/edit'};
  }
  match = clean.match(/^https?:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/i) || clean.match(/^https?:\/\/drive\.google\.com\/(?:open|uc)\?(?:[^#&]*&)*id=([A-Za-z0-9_-]+)/i);
  return match ? {fileId: match[1], googleType: 'UNKNOWN', googleUrl: 'https://drive.google.com/open?id=' + match[1]} : null;
}


function bridgeOpenSpreadsheet_() { return SpreadsheetApp.openById(SCC_LITE_BRIDGE.SPREADSHEET_ID); }


function bridgeEnsureWorkbook_(spreadsheet) {
  Object.keys(SCC_LITE_BRIDGE.HEADERS).forEach(function(name) {
    var sheet = spreadsheet.getSheetByName(name);
    if (!sheet) sheet = spreadsheet.insertSheet(name);
    var header = SCC_LITE_BRIDGE.HEADERS[name];
    if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, header.length).setValues([header]);
    else bridgeAssertHeader_(sheet, header);
  });
  var system = spreadsheet.getSheetByName('_System');
  if (!system) system = spreadsheet.insertSheet('_System');
  if (system.getLastRow() === 0) system.getRange(1, 1, 1, 2).setValues([['key', 'value']]);
}


function bridgeReadObjects_(spreadsheet, sheetName, expectedHeader) {
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw new Error('Missing required sheet: ' + sheetName + '.');
  bridgeAssertHeader_(sheet, expectedHeader);
  if (sheet.getLastRow() < 2) return [];
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, expectedHeader.length).getValues();
  return values.filter(bridgeMeaningfulSheetRow_).map(function(row) {
    var object = {};
    expectedHeader.forEach(function(key, index) { object[key] = row[index]; });
    return object;
  });
}


function bridgeMeaningfulSheetRow_(row) {
  return (row || []).some(function(value) {
    return value !== '' && value !== null && value !== false;
  });
}


function bridgeWriteRows_(sheet, header, rows) {
  bridgeAssertHeader_(sheet, header);
  var oldRows = Math.max(0, sheet.getLastRow() - 1);
  if (rows.length) {
    var safeRows = rows.map(function(row) { return row.map(bridgeSheetInputValue_); });
    sheet.getRange(2, 1, safeRows.length, header.length).setValues(safeRows);
    SpreadsheetApp.flush();
  }
  if (oldRows > rows.length) sheet.getRange(2 + rows.length, 1, oldRows - rows.length, header.length).clearContent();
  SpreadsheetApp.flush();
}


function bridgeBuildSectionSnapshot_(existing, sectionId, replacement) {
  var section = String(sectionId || '').trim();
  if (!section || !replacement || !replacement.length) throw new Error('A complete non-empty section snapshot is required.');
  var seen = {};
  var existingByKey = {};
  (existing || []).forEach(function(row) {
    var existingKey = bridgeCacheKey_(row.section_id, row.date);
    if (existingKey) existingByKey[existingKey] = row;
  });
  replacement.forEach(function(row) {
    var key = bridgeCacheKey_(row.section_id, row.date);
    if (!key || String(row.section_id || '').trim() !== section || !String(row.text || '').trim()) {
      throw new Error('Invalid replacement cache row.');
    }
    if (seen[key]) throw new Error('Duplicate date in replacement section snapshot.');
    seen[key] = true;
  });
  var nextRows = replacement.map(function(row) {
    var copy = bridgeCopyObject_(row);
    var existingRow = existingByKey[bridgeCacheKey_(copy.section_id, copy.date)];
    if (existingRow && Object.prototype.hasOwnProperty.call(existingRow, 'ManualNote')) {
      copy.ManualNote = existingRow.ManualNote;
    }
    return copy;
  });
  return (existing || []).filter(function(row) {
    return String(row.section_id || '').trim() !== section;
  }).concat(nextRows);
}


function bridgeIsHealthStateRow_(row) {
  return !String(row && row.section_id || '').trim() &&
    String(row && row.course_name || '') === SCC_LITE_BRIDGE.HEALTH_ROW_MARKER;
}


function bridgeReplaceHealthStateRow_(rows, system, recordedAt) {
  var state = {version: 1, system: bridgeCopyObject_(system || {})};
  var healthRow = {
    section_id: '', course_name: SCC_LITE_BRIDGE.HEALTH_ROW_MARKER, date: '',
    source_title: '', source_url: '', text: JSON.stringify(state),
    last_success_at: recordedAt || new Date()
  };
  return (rows || []).filter(function(row) { return !bridgeIsHealthStateRow_(row); })
    .concat([healthRow]);
}


function bridgePersistHealthState_(spreadsheet, system) {
  var sheet = spreadsheet.getSheetByName('SchoolSourceCache');
  var header = SCC_LITE_BRIDGE.HEADERS.SchoolSourceCache;
  bridgeAssertHeader_(sheet, header);
  var rowNumber = 0;
  var bodyRows = Math.max(0, sheet.getLastRow() - 1);
  if (bodyRows) {
    var courseNames = sheet.getRange(2, 2, bodyRows, 1).getValues();
    courseNames.some(function(row, index) {
      if (String(row[0] || '') !== SCC_LITE_BRIDGE.HEALTH_ROW_MARKER) return false;
      rowNumber = index + 2;
      return true;
    });
  }
  var state = {version: 1, system: bridgeCopyObject_(system || {})};
  var row = {
    section_id: '', course_name: SCC_LITE_BRIDGE.HEALTH_ROW_MARKER, date: '',
    source_title: '', source_url: '', text: JSON.stringify(state), last_success_at: new Date()
  };
  var values = bridgeObjectToRow_(row, header).map(bridgeSheetInputValue_);
  if (rowNumber) sheet.getRange(rowNumber, 1, 1, header.length).setValues([values]);
  else sheet.appendRow(values);
  SpreadsheetApp.flush();
}


function bridgeAssertHeader_(sheet, expected) {
  var actual = sheet.getRange(1, 1, 1, expected.length).getDisplayValues()[0];
  for (var index = 0; index < expected.length; index += 1) if (String(actual[index]).trim() !== expected[index]) throw new Error('Unexpected header in ' + sheet.getName() + '.');
}


function bridgeSetSystemValues_(spreadsheet, updates) {
  var sheet = spreadsheet.getSheetByName('_System');
  if (!sheet) { sheet = spreadsheet.insertSheet('_System'); sheet.getRange(1, 1, 1, 2).setValues([['key', 'value']]); }
  var startRow = sheet.getLastRow() && String(sheet.getRange(1, 1).getDisplayValue()).toLowerCase() === 'key' ? 2 : 1;
  var values = sheet.getLastRow() >= startRow ? sheet.getRange(startRow, 1, sheet.getLastRow() - startRow + 1, 2).getValues() : [];
  var rowByKey = {};
  values.forEach(function(row, index) { if (row[0] !== '') rowByKey[String(row[0])] = index + startRow; });
  Object.keys(updates || {}).forEach(function(key) {
    var value = bridgeSheetInputValue_(updates[key]);
    if (rowByKey[key]) sheet.getRange(rowByKey[key], 2).setValue(value); else sheet.appendRow([key, value]);
  });
}


function bridgeObjectToRow_(object, header) { return header.map(function(key) { var value = object[key]; return value === undefined || value === null ? '' : value; }); }


function bridgeCopyObject_(object) {
  var copy = {};
  Object.keys(object || {}).forEach(function(key) { copy[key] = object[key]; });
  return copy;
}


function bridgeSheetInputValue_(value) {
  if (typeof value !== 'string') return value;
  if (value.charAt(0) === '=' || value.charAt(0) === "'") return "'" + value;
  return value;
}


function bridgeCacheKey_(sectionId, date) {
  var dateKey = bridgeDateKeyFromValue_(date);
  return String(sectionId || '').trim() && dateKey ? String(sectionId).trim() + '|' + dateKey : '';
}


function bridgeDateKeyFromValue_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') return isNaN(value.getTime()) ? '' : Utilities.formatDate(value, SCC_LITE_BRIDGE.TIMEZONE, 'yyyy-MM-dd');
  var text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}


function bridgeDaySpan_(from, to) {
  return Math.floor((new Date(to + 'T12:00:00Z').getTime() - new Date(from + 'T12:00:00Z').getTime()) / 86400000);
}


function bridgeIsDateKey_(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  var parts = String(value).split('-').map(Number);
  var date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 17, 0, 0));
  return date.getUTCFullYear() === parts[0] && date.getUTCMonth() + 1 === parts[1] && date.getUTCDate() === parts[2];
}


function bridgeTruthy_(value) {
  if (value === true || value === 1) return true;
  return ['true', '1', 'yes', 'y', 'enabled'].indexOf(String(value || '').trim().toLowerCase()) !== -1;
}


function bridgeCapContent_(content) {
  var text = String(content || '');
  if (text.length <= SCC_LITE_BRIDGE.MAX_CONTENT_CHARS) return text;
  var suffix = '\n\n[Content truncated at 49,000 characters.]';
  var truncated = text.slice(0, SCC_LITE_BRIDGE.MAX_CONTENT_CHARS - suffix.length);
  if (/[\uD800-\uDBFF]$/.test(truncated)) truncated = truncated.slice(0, -1);
  return truncated + suffix;
}


function bridgeHasRuntime_(startedAtMs) { return Date.now() - startedAtMs < SCC_LITE_BRIDGE.MAX_RUNTIME_MS - SCC_LITE_BRIDGE.COMMIT_RESERVE_MS; }


function bridgeIso_(date) { return Utilities.formatDate(date, 'UTC', "yyyy-MM-dd'T'HH:mm:ss'Z'"); }


function bridgeSanitizeError_(error) {
  var message = error && error.message ? error.message : String(error || 'Unknown error');
  return message.replace(/https?:\/\/\S+/gi, '[URL]').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, 180);
}


var SCC_LITE_BRIDGE_TEST_HOOKS = {
  doPost: doPost,
  collectSource: bridgeCollectSource_,
  collectOutbound: collectSccLiteSchoolSources,
  workerRequest: bridgeWorkerRequest_,
  extractDatedUnits: bridgeExtractDatedUnits_,
  extractStructuralUnits: bridgeExtractStructuralUnits_,
  extractCalendarGridUnits: bridgeExtractCalendarGridUnits_,
  extractRowTableUnits: bridgeExtractRowTableUnits_,
  extractSpreadsheetUnits: bridgeExtractSpreadsheetUnits_,
  combineDatedUnits: bridgeCombineDatedUnits_,
  meaningfulSheetRow: bridgeMeaningfulSheetRow_,
  buildSectionSnapshot: bridgeBuildSectionSnapshot_,
  replaceHealthStateRow: bridgeReplaceHealthStateRow_,
  parseAnchorDate: bridgeParseAnchorDate_,
  normalizeGoogleUrl: bridgeNormalizeGoogleUrl_,
  sheetInputValue: bridgeSheetInputValue_,
  cacheKey: bridgeCacheKey_,
  capContent: bridgeCapContent_
};
