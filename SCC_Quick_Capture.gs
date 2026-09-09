/**
 * Chromebook Quick Capture — standalone Apps Script web app.
 *
 * Required Script Properties:
 *   SCC_QUICK_CAPTURE_URL
 *   SCC_QUICK_CAPTURE_SECRET
 *   SCC_QUICK_CAPTURE_ACCESS_KEY
 */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('QuickCapture')
    .setTitle('SCC Quick Capture')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}


/** Browser-callable, narrowly scoped proxy for the Chromebook capture page. */
function submitQuickCapture(rawText, mutationId, accessKey, capturedAt) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Enter something to capture.');
  }
  if (rawText.length > 5000) throw new Error('Capture text must be 5,000 characters or fewer.');
  mutationId = String(mutationId || '');
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(mutationId)) {
    throw new Error('The capture request ID is invalid. Refresh the page and try again.');
  }

  var properties = PropertiesService.getScriptProperties();
  var expectedAccessKey = properties.getProperty('SCC_QUICK_CAPTURE_ACCESS_KEY') || '';
  if (!expectedAccessKey || !quickCaptureConstantTimeEqual_(String(accessKey || ''), expectedAccessKey)) {
    throw new Error('The capture access key is incorrect.');
  }
  var url = String(properties.getProperty('SCC_QUICK_CAPTURE_URL') || '').trim();
  var secret = String(properties.getProperty('SCC_QUICK_CAPTURE_SECRET') || '');
  if (!/^https:\/\//.test(url) || !/\/(?:inbox\/)?capture\/?$/.test(url) || !secret) {
    throw new Error('Quick Capture is not configured.');
  }

  url = url.replace(/\/inbox\/capture\/?$/, '/capture');
  var payload = {
    raw_text: rawText,
    source: 'CHROMEBOOK',
    timezone: Session.getScriptTimeZone(),
    mutation_id: mutationId
  };
  if (capturedAt !== undefined && capturedAt !== null && String(capturedAt).trim()) {
    capturedAt = String(capturedAt).trim();
    if (capturedAt.length > 80) throw new Error('The capture timestamp is invalid. Please retry.');
    payload.captured_at = capturedAt;
  }
  var response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json; charset=utf-8',
    headers: {Authorization: 'Bearer ' + secret},
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  var parsed;
  try {
    parsed = JSON.parse(response.getContentText());
  } catch (ignored) {
    throw new Error('The capture service returned an invalid response. Please retry.');
  }
  if (code < 200 || code >= 300 || !parsed || parsed.ok !== true || (!parsed.task && !(parsed.legacy_processed === true && parsed.entry))) {
    throw new Error('The capture was not accepted. Please retry.');
  }
  var accepted = parsed.task || {task_id: parsed.entry.id, created_at: parsed.entry.created_at};
  var result = {
    ok: true,
    id: String(accepted.task_id || ''),
    created_at: String(accepted.created_at || ''),
    replay: parsed.replay === true
  };
  if (accepted.captured_at !== undefined && accepted.captured_at !== null) {
    result.captured_at = String(accepted.captured_at);
  }
  if (accepted.received_at !== undefined && accepted.received_at !== null) {
    result.received_at = String(accepted.received_at);
  }
  return result;
}


function quickCaptureConstantTimeEqual_(left, right) {
  left = String(left || '');
  right = String(right || '');
  if (left.length !== right.length) return false;
  var difference = 0;
  for (var index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}


var SCC_QUICK_CAPTURE_TEST_HOOKS = {
  constantTimeEqual: quickCaptureConstantTimeEqual_,
  submitQuickCapture: submitQuickCapture
};
