const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {loadAppsScript} = require('./helpers/apps-script.cjs');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'QuickCapture.html'), 'utf8');

function loadQuickCapture(overrides) {
  return loadAppsScript(path.join(root, 'SCC_Quick_Capture.gs'), Object.assign({
    console,
    Utilities: {
      Charset: {UTF_8: 'UTF_8'},
      DigestAlgorithm: {SHA_256: 'SHA_256'},
      computeDigest: (_algorithm, value) => Array.from(crypto.createHash('sha256').update(String(value)).digest()),
    },
  }, overrides));
}

const properties = {
  SCC_QUICK_CAPTURE_URL: 'https://scc.example/inbox/capture',
  SCC_QUICK_CAPTURE_SECRET: 'worker-secret',
  SCC_QUICK_CAPTURE_ACCESS_KEY: 'page-key',
};
let fetchRequest;
let rejection;
let acknowledgement;
const server = loadQuickCapture({
  Session: {getScriptTimeZone: () => 'America/New_York'},
  PropertiesService: {getScriptProperties: () => ({getProperty: (key) => properties[key] || ''})},
  UrlFetchApp: {
    fetch: (url, options) => {
      fetchRequest = {url, options};
      if (rejection) return {
        getResponseCode: () => rejection.status,
        getContentText: () => JSON.stringify({ok: false, error: rejection.error}),
      };
      return {
        getResponseCode: () => 201,
        getContentText: () => JSON.stringify(acknowledgement || {
          ok: true,
          task: {task_id: 'capture:stable-id', created_at: '2026-09-02T12:00:00.000Z'},
          replay: false,
        }),
      };
    },
  },
  HtmlService: {
    createHtmlOutputFromFile: (name) => ({
      name,
      setTitle(title) { this.title = title; return this; },
      addMetaTag(key, value) { this.meta = [key, value]; return this; },
    }),
  },
});

const page = server.doGet({parameter: {}});
assert.deepStrictEqual(JSON.parse(JSON.stringify(page)), {
  name: 'QuickCapture',
  title: 'SCC Quick Capture',
  meta: ['viewport', 'width=device-width, initial-scale=1'],
});
const raw = '  physics worksheet page 14 due tomorrow\n';
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(server.submitQuickCapture(raw, 'capture_request_123', 'page-key'))),
  {ok: true, id: 'capture:stable-id', created_at: '2026-09-02T12:00:00.000Z', replay: false},
);
assert.strictEqual(fetchRequest.url, 'https://scc.example/capture');
assert.strictEqual(fetchRequest.options.headers.Authorization, 'Bearer worker-secret');
assert.deepStrictEqual(JSON.parse(fetchRequest.options.payload), {
  raw_text: raw,
  source: 'CHROMEBOOK', timezone: 'America/New_York',
  mutation_id: 'capture_request_123',
});
server.submitQuickCapture(raw, 'capture_request_timestamp', 'page-key', '2026-09-02T12:01:00.000Z');
assert.deepStrictEqual(JSON.parse(fetchRequest.options.payload), {
  raw_text: raw,
  source: 'CHROMEBOOK', timezone: 'America/New_York',
  mutation_id: 'capture_request_timestamp',
  captured_at: '2026-09-02T12:01:00.000Z',
});
assert.throws(() => server.submitQuickCapture('   ', 'capture_request_124', 'page-key'), /Enter something/);
assert.throws(() => server.submitQuickCapture('valid', 'capture_request_125', 'wrong'), /access key is incorrect/);
assert.throws(() => server.submitQuickCapture('x'.repeat(5001), 'capture_request_126', 'page-key'), /5,000/);

for (const [status, error, message] of [
  [409, 'private request details', /Capture conflict:/],
  [400, 'Idempotency conflict: capture ID reused with different content', /Capture conflict:/],
  [400, 'captured_at must be an exact ISO-8601 timestamp with a timezone', /Capture rejected:/],
  [413, 'Request body is too large', /Capture rejected:/],
  [400, 'SQLite manual mutation failed', /Please retry/],
  [503, 'Temporarily unavailable', /Please retry/],
]) {
  rejection = {status, error};
  assert.throws(() => server.submitQuickCapture(raw, 'capture_request_123', 'page-key'), message);
}
rejection = null;
for (const body of [
  {ok: true, task: {task_id: {}}},
  {ok: true, legacy_processed: true, entry: {id: '   '}},
]) {
  acknowledgement = body;
  assert.throws(() => server.submitQuickCapture(raw, 'capture_request_123', 'page-key'), /Please retry/);
}
acknowledgement = null;
assert.strictEqual(fetchRequest.options.followRedirects, false);
assert.throws(() => server.submitQuickCapture(raw, ['capture_request_123'], 'page-key'), /request ID/);
assert.throws(() => server.submitQuickCapture(raw, 'capture_request_123', ['page-key']), /access key/);
assert.throws(() => server.submitQuickCapture(raw, 'capture_request_123', 'page-key', []), /timestamp/);

function element(initialValue = '') {
  return {
    value: initialValue,
    textContent: '',
    className: '',
    disabled: false,
    hidden: true,
    listeners: {},
    open: false,
    focused: false,
    addEventListener(type, callback) { this.listeners[type] = callback; },
    showModal() { this.open = true; },
    close() { this.open = false; },
    focus() { this.focused = true; },
  };
}

// Escape dispatches a cancelable event, then the browser closes the dialog
// unless its listener prevents that default action.
function pressEscape(dialog) {
  let prevented = false;
  if (dialog.listeners.cancel) {
    dialog.listeners.cancel({preventDefault() { prevented = true; }});
  }
  if (!prevented) dialog.close();
  return prevented;
}

const ids = [
  'captureForm', 'captureText', 'accessKey', 'status', 'reviewDialog', 'reviewText',
  'submitButton', 'cancelButton', 'forgetKeyButton', 'charCount', 'reviewButton', 'reviewTitle', 'storageNotice',
];
const elements = Object.fromEntries(ids.map((id) => [id, element()]));
function storage(values) {
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}
const localValues = new Map([['sccCaptureAccessKey', 'page-key']]);
const sessionValues = new Map();
const calls = [];
const storedAtDispatch = [];
let synchronousError;
let failStorageWrite = false;
let successHandler;
let failureHandler;
const runner = {
  withSuccessHandler(callback) { successHandler = callback; return this; },
  withFailureHandler(callback) { failureHandler = callback; return this; },
  submitQuickCapture(...args) {
    if (synchronousError) throw synchronousError;
    storedAtDispatch.push(sessionValues.get('sccCapturePending'));
    calls.push(args);
  },
};
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, 'frontend script must exist');
const browser = {
  console,
  Error,
  Math,
  Date,
  document: {getElementById: (id) => elements[id]},
  google: {script: {run: runner}},
};
browser.window = {
  crypto: {randomUUID: () => '11111111-2222-4333-8444-555555555555'},
  sessionStorage: {
    ...storage(sessionValues),
    setItem(key, value) {
      if (failStorageWrite) throw new Error('Storage full');
      sessionValues.set(key, String(value));
    },
  },
  localStorage: storage(localValues),
};
vm.createContext(browser);
vm.runInContext(scriptMatch[1], browser, {filename: 'QuickCapture.html'});

assert.match(html, /<textarea[^>]+maxlength="5000"/);
assert.match(html, /Submit this exact text\?/);
assert.strictEqual(elements.accessKey.value, 'page-key', 'saved key should prefill from localStorage');
let prevented = false;
elements.captureForm.listeners.submit({preventDefault: () => { prevented = true; }});
assert.ok(prevented);
assert.strictEqual(elements.status.textContent, 'Enter something to capture.');
assert.strictEqual(calls.length, 0);

elements.accessKey.value = 'page-key';
elements.captureText.value = raw;
elements.captureText.listeners.input();
elements.captureForm.listeners.submit({preventDefault() {}});
assert.strictEqual(elements.reviewText.textContent, raw);
assert.ok(elements.reviewDialog.open);
assert.strictEqual(calls.length, 0, 'review must not submit');
assert.strictEqual(pressEscape(elements.reviewDialog), false, 'Escape should dismiss an unsent review');
assert.strictEqual(elements.reviewDialog.open, false);
assert.strictEqual(elements.captureText.value, raw, 'dismissing review must preserve the draft');
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
elements.submitButton.listeners.click();
assert.strictEqual(calls.length, 1, 'repeated clicks while pending must not duplicate submission');
assert.strictEqual(pressEscape(elements.reviewDialog), true, 'Escape must not dismiss a pending upload');
assert.ok(elements.reviewDialog.open, 'pending dialog must keep the draft inaccessible until upload finishes');
assert.deepStrictEqual(calls[0].slice(0, 3), [raw, 'capture_11111111_2222_4333_8444_555555555555', 'page-key']);
assert.match(calls[0][3], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
assert.deepStrictEqual(JSON.parse(storedAtDispatch[0]), {
  text: raw, mutationId: calls[0][1], capturedAt: calls[0][3],
});
successHandler({ok: true, id: 'capture:stable-id'});
assert.strictEqual(elements.captureText.value, '');
assert.strictEqual(elements.status.textContent, 'Saved. Ready for another capture.');
assert.ok(elements.captureText.focused);
assert.strictEqual(localValues.get('sccCaptureAccessKey'), 'page-key', 'successful capture should persist the key');
assert.strictEqual(sessionValues.has('sccCapturePending'), false, 'successful capture should clear the pending record');
assert.strictEqual(elements.reviewDialog.open, false, 'success should close the pending dialog');

elements.forgetKeyButton.listeners.click();
assert.strictEqual(localValues.has('sccCaptureAccessKey'), false, 'forget should clear localStorage');
assert.strictEqual(elements.accessKey.value, '');
elements.accessKey.value = 'page-key';

elements.captureText.value = 'bio vocab due thurs';
elements.captureText.listeners.input();
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
failureHandler(new Error('Network unavailable'));
assert.strictEqual(elements.captureText.value, 'bio vocab due thurs');
assert.match(elements.status.textContent, /retry in this tab/i);
assert.strictEqual(elements.status.className, 'error');
assert.strictEqual(sessionValues.has('sccCapturePending'), true, 'failed capture should keep the exact submission');
assert.strictEqual(elements.reviewDialog.open, false, 'failure should return to the retained draft');
elements.captureForm.listeners.submit({preventDefault() {}});
assert.strictEqual(pressEscape(elements.reviewDialog), false, 'Escape should work again after failure');

const failedCall = calls.at(-1);
sessionValues.set('sccCaptureMutationId', 'capture_old_split_record');
sessionValues.set('sccCaptureCapturedAt', '2026-01-01T00:00:00.000Z');
vm.runInContext(scriptMatch[1], browser, {filename: 'QuickCapture.html'});
assert.strictEqual(elements.captureText.value, failedCall[0]);
elements.accessKey.value = 'page-key';
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
assert.deepStrictEqual(calls.at(-1), failedCall, 'reload must retry the same exact submission');
for (const [error, message] of [
  ['Capture conflict: request ID already used.', /check your to-dos/i],
  ['Capture rejected: invalid request.', /review or edit/i],
]) {
  failureHandler(new Error(error));
  assert.match(elements.status.textContent, message);
  assert.doesNotMatch(elements.status.textContent, /retry in this tab/i);
  elements.captureForm.listeners.submit({preventDefault() {}});
  elements.submitButton.listeners.click();
}

elements.accessKey.focus = function () {
  assert.strictEqual(elements.reviewDialog.open, false, 'close the modal before focusing the access key');
  this.focused = true;
};
elements.accessKey.value = 'stale-key';
elements.captureText.listeners.input();
failureHandler(new Error('The capture access key is incorrect.'));
assert.strictEqual(localValues.has('sccCaptureAccessKey'), false, 'invalid saved key should be forgotten');
assert.strictEqual(elements.accessKey.value, '');
assert.match(elements.status.textContent, /saved key no longer works/i);

elements.accessKey.value = 'page-key';
elements.captureText.value = 'A different capture';
browser.window.crypto.randomUUID = () => '21111111-2222-4333-8444-555555555555';
failStorageWrite = true;
synchronousError = new Error('Dispatch unavailable');
elements.captureText.listeners.input();
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
assert.strictEqual(elements.reviewDialog.open, false);
assert.strictEqual(elements.submitButton.disabled, false);
assert.strictEqual(elements.cancelButton.disabled, false);
assert.strictEqual(elements.storageNotice.hidden, false);
assert.match(elements.status.textContent, /retry in this tab/i);
synchronousError = null;
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
const changedCall = calls.at(-1);
assert.strictEqual(changedCall[0], 'A different capture');
assert.notStrictEqual(changedCall[1], failedCall[1], 'a changed draft must get a fresh ID even when storage fails');
failureHandler(new Error('Network unavailable'));
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
assert.deepStrictEqual(calls.at(-1), changedCall, 'retry must work in memory when storage writes fail');

failStorageWrite = false;
sessionValues.clear();
sessionValues.set('sccCaptureDraft', 'Legacy workbook capture');
sessionValues.set('sccCaptureMutationId', 'capture_legacy_split_id');
sessionValues.set('sccCaptureCapturedAt', '2026-11-30T17:00:00.000Z');
vm.runInContext(scriptMatch[1], browser, {filename: 'QuickCapture.html'});
assert.strictEqual(elements.captureText.value, 'Legacy workbook capture');
elements.accessKey.value = 'page-key';
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
assert.deepStrictEqual(calls.at(-1), [
  'Legacy workbook capture',
  'capture_legacy_split_id',
  'page-key',
  '2026-11-30T17:00:00.000Z',
]);
assert.strictEqual(sessionValues.has('sccCaptureMutationId'), false);
assert.strictEqual(sessionValues.has('sccCaptureCapturedAt'), false);
successHandler({ok: true, id: 'capture:legacy-id'});

console.log('Quick Capture Apps Script/frontend tests passed.');
