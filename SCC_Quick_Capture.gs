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
  if (typeof mutationId !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/.test(mutationId)) {
    throw new Error('The capture request ID is invalid. Refresh the page and try again.');
  }

  var properties = PropertiesService.getScriptProperties();
  var expectedAccessKey = properties.getProperty('SCC_QUICK_CAPTURE_ACCESS_KEY') || '';
  if (!expectedAccessKey || typeof accessKey !== 'string' || !quickCaptureConstantTimeEqual_(accessKey, expectedAccessKey)) {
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
  if (capturedAt != null && typeof capturedAt !== 'string') throw new Error('Capture rejected: invalid timestamp.');
  if (capturedAt && capturedAt.trim()) {
    capturedAt = capturedAt.trim();
    if (capturedAt.length > 80) throw new Error('Capture rejected: invalid timestamp.');
    payload.captured_at = capturedAt;
  }
  var response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json; charset=utf-8',
    headers: {Authorization: 'Bearer ' + secret},
    payload: JSON.stringify(payload),
    followRedirects: false,
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  if (code === 409) throw new Error('Capture conflict: request ID already used.');
  if (code === 401 || code === 403) throw new Error('Quick Capture is not configured.');
  if (code === 413 || code === 422) throw new Error('Capture rejected: invalid request.');
  var parsed;
  try {
    parsed = JSON.parse(response.getContentText());
  } catch (ignored) {
    throw new Error('The capture service returned an invalid response. Please retry.');
  }
  // The current Worker also reports SQLite conflicts and validation failures as HTTP 400.
  if (code === 400 && parsed && typeof parsed.error === 'string') {
    if (/^Idempotency conflict:/i.test(parsed.error)) throw new Error('Capture conflict: request ID already used.');
    if (/^(?:A JSON request body is required|(?:raw_text|captured_at|source|mutation_id) (?:is |must )|Invalid (?:captured_at|timezone|due_at))/i.test(parsed.error)) {
      throw new Error('Capture rejected: invalid request.');
    }
  }
  if (code < 200 || code >= 300 || !parsed || parsed.ok !== true || (!parsed.task && !(parsed.legacy_processed === true && parsed.entry))) {
    throw new Error('The capture was not accepted. Please retry.');
  }
  var accepted = parsed.task || {task_id: parsed.entry.id, created_at: parsed.entry.created_at};
  if (typeof accepted.task_id !== 'string' || !accepted.task_id.trim()) {
    throw new Error('The capture service returned an invalid response. Please retry.');
  }
  var result = {
    ok: true,
    id: accepted.task_id,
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
