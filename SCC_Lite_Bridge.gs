/** SCHOOL-account read-only provider bridge. Cloudflare owns scheduling and SQLite ingestion. */
var SCC_LITE_BRIDGE = Object.freeze({TIMEZONE: 'America/New_York'});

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
  if ((extracted.blocks || []).length > 2000) throw new Error('Source block limit exceeded; incomplete extraction.');
  var items = (extracted.blocks || []).map(function(block, index) {
    if (Array.isArray(block.cells) && block.cells.length > 200) throw new Error('Source cell limit exceeded; incomplete extraction.');
    var cells = Array.isArray(block.cells) ? block.cells : null;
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

function bridgeDateKeyFromValue_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') return isNaN(value.getTime()) ? '' : Utilities.formatDate(value, SCC_LITE_BRIDGE.TIMEZONE, 'yyyy-MM-dd');
  var text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function bridgeSanitizeError_(error) {
  var message = error && error.message ? error.message : String(error || 'Unknown error');
  return message.replace(/https?:\/\/\S+/gi, '[URL]').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, 180);
}

var SCC_LITE_BRIDGE_TEST_HOOKS = {doPost: doPost, collectSource: bridgeCollectSource_};
