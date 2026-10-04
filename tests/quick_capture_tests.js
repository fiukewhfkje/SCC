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
const server = loadQuickCapture({
  Session: {getScriptTimeZone: () => 'America/New_York'},
  PropertiesService: {getScriptProperties: () => ({getProperty: (key) => properties[key] || ''})},
  UrlFetchApp: {
    fetch: (url, options) => {
      fetchRequest = {url, options};
      return {
        getResponseCode: () => 201,
        getContentText: () => JSON.stringify({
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

function element(initialValue = '') {
  return {
    value: initialValue,
    textContent: '',
    className: '',
    disabled: false,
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
  'submitButton', 'cancelButton', 'forgetKeyButton', 'charCount', 'reviewButton', 'reviewTitle',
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
let successHandler;
let failureHandler;
const runner = {
  withSuccessHandler(callback) { successHandler = callback; return this; },
  withFailureHandler(callback) { failureHandler = callback; return this; },
  submitQuickCapture(...args) { calls.push(args); },
};
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, 'frontend script must exist');
const browser = {
  console,
  Error,
  Math,
  Date,
  document: {getElementById: (id) => elements[id]},
  sessionStorage: storage(sessionValues),
  localStorage: storage(localValues),
  google: {script: {run: runner}},
};
browser.window = {
  crypto: {randomUUID: () => '11111111-2222-4333-8444-555555555555'},
  sessionStorage: storage(sessionValues),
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
assert.strictEqual(sessionValues.get('sccCaptureCapturedAt'), calls[0][3]);
successHandler({ok: true, id: 'capture:stable-id'});
assert.strictEqual(elements.captureText.value, '');
assert.strictEqual(elements.status.textContent, 'Saved. Ready for another capture.');
assert.ok(elements.captureText.focused);
assert.strictEqual(localValues.get('sccCaptureAccessKey'), 'page-key', 'successful capture should persist the key');
assert.strictEqual(sessionValues.has('sccCaptureCapturedAt'), false, 'successful capture should clear the timestamp');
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
assert.strictEqual(elements.status.textContent, 'Network unavailable');
assert.strictEqual(elements.status.className, 'error');
assert.strictEqual(sessionValues.has('sccCaptureCapturedAt'), true, 'failed capture should keep the timestamp');
assert.strictEqual(elements.reviewDialog.open, false, 'failure should return to the retained draft');
elements.captureForm.listeners.submit({preventDefault() {}});
assert.strictEqual(pressEscape(elements.reviewDialog), false, 'Escape should work again after failure');

elements.accessKey.value = 'stale-key';
elements.captureText.listeners.input();
elements.captureForm.listeners.submit({preventDefault() {}});
elements.submitButton.listeners.click();
failureHandler(new Error('The capture access key is incorrect.'));
assert.strictEqual(localValues.has('sccCaptureAccessKey'), false, 'invalid saved key should be forgotten');
assert.strictEqual(elements.accessKey.value, '');
assert.match(elements.status.textContent, /saved key no longer works/i);

console.log('Quick Capture Apps Script/frontend tests passed.');
