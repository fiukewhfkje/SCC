/** SCHOOL-account read-only provider bridge. Cloudflare owns scheduling and SQLite ingestion. */
var SCC_BRIDGE = Object.freeze({
  TIMEZONE: 'America/New_York',
  MAX_ROWS: 2000,
  MAX_COLUMNS: 200,
  // Match the Worker's SCHOOL bridge response limit.
  MAX_RESPONSE_CHARS: 2000000,
  SHEET_BATCH_CELLS: 1000
});

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e && e.postData && e.postData.contents);
    if (Object.prototype.toString.call(body) !== '[object Object]') throw new Error();
  } catch (ignored) {
    return bridgeJsonOutput_({
      ok: false,
      contract_version: 1,
      code: 'INVALID_REQUEST_BODY',
      error: 'A JSON object is required.'
    });
  }
  var expected = PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET');

  if (!expected || typeof body.secret !== 'string' || !bridgeConstantTimeEqual_(body.secret, expected)) {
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

function bridgeCollectSource_(target) {
  var fileId = target.file_id;
  var sourceType = typeof target.source_type === 'string' ? target.source_type.toUpperCase() : '';
  if (typeof target.source_id !== 'string' || !target.source_id.trim() ||
      typeof target.section_id !== 'string' || !target.section_id.trim() ||
      typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{5,200}$/.test(fileId) ||
      ['DOC', 'SHEET'].indexOf(sourceType) === -1) {
    throw new Error('Invalid collect_source target.');
  }
  var result = {
    ok: true,
    contract_version: 1,
    items: [],
    provider_metadata: {file_id: fileId, title: '', source_type: sourceType}
  };
  var responseChars = JSON.stringify(result).length;
  function checkResponseSize() {
    if (responseChars > SCC_BRIDGE.MAX_RESPONSE_CHARS) {
      throw new Error('Source response limit exceeded; incomplete extraction.');
    }
  }
  function addBlock(block, index) {
    if (index >= SCC_BRIDGE.MAX_ROWS) throw new Error('Source block limit exceeded; incomplete extraction.');
    var cells = Array.isArray(block.cells) ? block.cells : null;
    if (cells && cells.length > SCC_BRIDGE.MAX_COLUMNS) throw new Error('Source cell limit exceeded; incomplete extraction.');
    var content = cells ? {cells: cells} : {text: String(block.text || '')};
    if (cells ? !cells.length : !content.text) return;
    var item = {
      item_id: 'school-google:' + fileId + ':' + index,
      kind: cells ? 'GOOGLE_SHEET_ROW' : 'GOOGLE_DOC_BLOCK',
      content: content,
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
    responseChars += JSON.stringify(item).length + (result.items.length ? 1 : 0);
    checkResponseSize();
    result.items.push(item);
  }
  var extracted = bridgeExtractSource_(fileId, sourceType, addBlock);
  (extracted.blocks || []).forEach(addBlock);
  result.provider_metadata.title = String(extracted.title || '');
  responseChars += JSON.stringify(result.provider_metadata.title).length - 2;
  checkResponseSize();
  return result;
}

function bridgeJsonOutput_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function bridgeExtractSource_(fileId, requestedType, addBlock) {
  return requestedType === 'DOC' ? bridgeExtractDocument_(fileId) : bridgeExtractSheet_(fileId, addBlock);
}

function bridgeExtractDocument_(fileId) {
  var document = DocumentApp.openById(fileId);
  var blocks = [];
  var tabs = document.getTabs && document.getTabs();
  if (tabs && tabs.length) tabs.forEach(function(tab) { bridgeReadDocumentTab_(tab, [], blocks); });
  else bridgeReadDocumentContainer_(document.getBody(), blocks);
  return {title: document.getName(), blocks: blocks};
}

function bridgeReadDocumentTab_(tab, parentTitles, output) {
  var path = parentTitles.concat([tab.getTitle()]);
  bridgeReadDocumentContainer_(tab.asDocumentTab().getBody(), output, path.join(' / '));
  tab.getChildTabs().forEach(function(child) { bridgeReadDocumentTab_(child, path, output); });
}

function bridgeLiteralText_(element) {
  var text = element.editAsText ? element.editAsText() : element.asText ? element.asText() : element;
  var literal = text.getText();
  if (!text.getTextAttributeIndices || !text.getLinkUrl) return literal;
  var starts = text.getTextAttributeIndices();
  return starts.map(function(start, index) {
    var value = literal.slice(start, index + 1 < starts.length ? starts[index + 1] : literal.length);
    var url = text.getLinkUrl(start);
    return value + (url && /^https?:\/\//i.test(url) ? ' <' + url + '>' : '');
  }).join('');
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
        for (var cellIndex = 0; cellIndex < row.getNumCells(); cellIndex += 1) cells.push(bridgeLiteralText_(row.getCell(cellIndex)));
        var rowText = cells.join('\t').trim();
        output.push({kind: 'DOC_TABLE_ROW', tableId: tableId, rowIndex: rowIndex,
          cells: cells, anchor: '', text: rowText});
      }
    } else if (type === DocumentApp.ElementType.PARAGRAPH || type === DocumentApp.ElementType.LIST_ITEM) {
      var paragraphText = bridgeLiteralText_(child);
      if (paragraphText && paragraphText.trim()) output.push({kind: 'DOC_PARAGRAPH', anchor: paragraphText, text: paragraphText});
    }
  }
}

function bridgeExtractSheet_(fileId, addBlock) {
  var spreadsheet = SpreadsheetApp.openById(fileId);
  var scannedRows = 0;
  var blockIndex = 0;
  spreadsheet.getSheets().forEach(function(sheet) {
    var lastRow = sheet.getLastRow();
    var lastColumn = sheet.getLastColumn();
    if (!lastRow || !lastColumn) return;
    scannedRows += lastRow;
    if (scannedRows > SCC_BRIDGE.MAX_ROWS) throw new Error('Source row limit exceeded; incomplete extraction.');
    if (lastColumn > SCC_BRIDGE.MAX_COLUMNS) throw new Error('Source cell limit exceeded; incomplete extraction.');
    var sheetName = sheet.getName();
    var dateColumns = Math.min(lastColumn, 3);
    var batchRows = Math.floor(SCC_BRIDGE.SHEET_BATCH_CELLS / lastColumn);
    for (var firstRow = 1; firstRow <= lastRow; firstRow += batchRows) {
      var rowCount = Math.min(batchRows, lastRow - firstRow + 1);
      var range = sheet.getRange(firstRow, 1, rowCount, lastColumn);
      var display = range.getDisplayValues();
      var values = null;
      for (var rowIndex = 0; rowIndex < display.length; rowIndex += 1) {
        var cells = display[rowIndex];
        while (cells.length && cells[cells.length - 1] === '') cells.pop();
        if (!cells.length) continue;
        if (!values) {
          values = (dateColumns === lastColumn ? range : sheet.getRange(firstRow, 1, rowCount, dateColumns)).getValues();
        }
        var anchor = '';
        for (var cellIndex = 0; cellIndex < Math.min(dateColumns, cells.length); cellIndex += 1) {
          var valueDate = bridgeDateKeyFromValue_(values[rowIndex][cellIndex]);
          if (valueDate) { anchor = valueDate; break; }
          if (!anchor && cells[cellIndex]) anchor = cells[cellIndex];
        }
        addBlock({kind: 'SHEET_ROW', sheetName: sheetName, cells: cells, anchor: anchor}, blockIndex++);
      }
    }
  });
  return {title: spreadsheet.getName()};
}

function bridgeDateKeyFromValue_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') return isNaN(value.getTime()) ? '' : Utilities.formatDate(value, SCC_BRIDGE.TIMEZONE, 'yyyy-MM-dd');
  var text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function bridgeSanitizeError_(error) {
  var message = error && error.message ? error.message : String(error || 'Unknown error');
  return message.replace(/https?:\/\/\S+/gi, '[URL]').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, 180);
}

function bridgeConstantTimeEqual_(left, right) {
  left = String(left || '');
  right = String(right || '');
  if (left.length !== right.length) return false;
  var difference = 0;
  for (var index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

var SCC_BRIDGE_TEST_HOOKS = {doPost: doPost, collectSource: bridgeCollectSource_};
