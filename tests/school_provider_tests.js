const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const {loadAppsScript, formatDate} = require('./helpers/apps-script.cjs');
function loadHooks(file, hookName, overrides = {}) {
  const context = loadAppsScript(file, Object.assign({
    console,
    Utilities: {
      formatDate,
      getUuid: () => '11111111-2222-3333-4444-555555555555',
      Charset: {UTF_8: 'UTF_8'},
      DigestAlgorithm: {SHA_256: 'SHA_256'},
      computeDigest: (_algorithm, value) => Array.from(crypto.createHash('sha256').update(String(value), 'utf8').digest()),
    },
  }, overrides));
  return context[hookName];
}

const root=path.resolve(__dirname,'..');
const bridgeCollector = loadHooks(path.join(root, 'SCC_Lite_Bridge.gs'), 'SCC_LITE_BRIDGE_TEST_HOOKS', {
  DocumentApp: {
    ElementType: {TABLE: 'TABLE', PARAGRAPH: 'PARAGRAPH', LIST_ITEM: 'LIST_ITEM'},
    openById: (fileId) => ({
      getName: () => `Teacher plan ${fileId}`,
      getTabs: () => [],
      getBody: () => ({
        getNumChildren: () => 1,
        getChild: () => ({
          getType: () => 'PARAGRAPH',
          asText: () => ({getText: () => '2026-08-31 Momentum practice'}),
        }),
      }),
    }),
  },
});
const bridgePayload = JSON.parse(JSON.stringify(bridgeCollector.collectSource({
  source_id: 'school-source',
  section_id: 'physics-section',
  file_id: 'teacher-file',
  source_type: 'DOC',
})));
assert.deepStrictEqual(bridgePayload, {
  ok: true,
  contract_version: 1,
  items: [{
    item_id: 'school-google:teacher-file:0',
    kind: 'GOOGLE_DOC_BLOCK',
    content: {text: '2026-08-31 Momentum practice'},
    source_order: [0],
    provider_metadata: {block_kind: 'DOC_PARAGRAPH', anchor: '2026-08-31 Momentum practice', block_index: 0, row_index: null, table_id: '', sheet_name: ''},
  }],
  provider_metadata: {file_id: 'teacher-file', title: 'Teacher plan teacher-file', source_type: 'DOC'},
});
const bridgeStructuredCollector = loadHooks(path.join(root, 'SCC_Lite_Bridge.gs'), 'SCC_LITE_BRIDGE_TEST_HOOKS', {
  DocumentApp: {
    ElementType: {TABLE: 'TABLE', PARAGRAPH: 'PARAGRAPH', LIST_ITEM: 'LIST_ITEM'},
    openById: () => {
      const tableRows = [
        ['Date', 'Task'],
        ['2026-08-31', 'Table task'],
      ].map((values) => ({
        getNumCells: () => values.length,
        getCell: (index) => ({getText: () => values[index]}),
      }));
      const children = [
        {getType: () => 'PARAGRAPH', asText: () => ({getText: () => '2026-08-31 Before table'})},
        {
          getType: () => 'TABLE',
          asTable: () => ({
            getNumRows: () => tableRows.length,
            getRow: (index) => tableRows[index],
          }),
        },
        {getType: () => 'PARAGRAPH', asText: () => ({getText: () => '2026-08-31 After table'})},
      ];
      return {
        getName: () => 'Structured teacher plan',
        getTabs: () => [],
        getBody: () => ({
          getNumChildren: () => children.length,
          getChild: (index) => children[index],
        }),
      };
    },
  },
});
const structuredBridgePayload = JSON.parse(JSON.stringify(bridgeStructuredCollector.collectSource({
  source_id: 'school-source',
  section_id: 'physics-section',
  file_id: 'teacher-file',
  source_type: 'DOC',
})));
assert.deepStrictEqual(structuredBridgePayload.items.map((item) => item.source_order), [[0], [1], [2], [3]]);
assert.equal(structuredBridgePayload.items[1].provider_metadata.table_id, 'root|table|1|1');
assert.equal(structuredBridgePayload.items[2].provider_metadata.table_id, 'root|table|1|1');
assert.deepStrictEqual(structuredBridgePayload.items[2].content.cells, ['2026-08-31', 'Table task']);
assert.throws(
  () => bridgeCollector.collectSource({source_id: 'school-source', section_id: 'physics-section', file_id: '../bad', source_type: 'DOC'}),
  /Invalid collect_source target/
);

let bridgeHttpGoogleReads = 0;
let bridgeHttpMutationCalls = 0;
const bridgeHttp = loadHooks(path.join(root, 'SCC_Lite_Bridge.gs'), 'SCC_LITE_BRIDGE_TEST_HOOKS', {
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => key === 'BRIDGE_SECRET' ? 'bridge-secret' : '',
      setProperty: () => { bridgeHttpMutationCalls += 1; },
      deleteProperty: () => { bridgeHttpMutationCalls += 1; },
    }),
  },
  ContentService: {
    MimeType: {JSON: 'application/json'},
    createTextOutput: (text) => ({text, setMimeType() { return this; }}),
  },
  DocumentApp: {
    ElementType: {TABLE: 'TABLE', PARAGRAPH: 'PARAGRAPH', LIST_ITEM: 'LIST_ITEM'},
    openById: () => {
      bridgeHttpGoogleReads += 1;
      return {
        getName: () => 'Read-only source',
        getTabs: () => [],
        getBody: () => ({
          getNumChildren: () => 1,
          getChild: () => ({
            getType: () => 'PARAGRAPH',
            asText: () => ({getText: () => '2026-09-01 Read-only source block'}),
          }),
        }),
      };
    },
  },
  SpreadsheetApp: {openById: () => { bridgeHttpMutationCalls += 1; throw new Error('unexpected spreadsheet access'); }},
  UrlFetchApp: {fetch: () => { bridgeHttpMutationCalls += 1; throw new Error('unexpected mirror access'); }},
  LockService: {getScriptLock: () => { bridgeHttpMutationCalls += 1; throw new Error('unexpected lock access'); }},
});
function bridgePost(body) {
  return bridgeHttp.doPost({postData: {contents: JSON.stringify(body)}});
}
assert.deepStrictEqual(
  JSON.parse(bridgePost({secret: 'wrong'}).text),
  {ok: false, contract_version: 1, code: 'BRIDGE_AUTHENTICATION_FAILED'}
);
assert.strictEqual(bridgeHttpGoogleReads, 0);
assert.deepStrictEqual(
  JSON.parse(bridgePost({secret: 'bridge-secret', action: 'probe_auth', contract_version: 1}).text),
  {ok: true, contract_version: 1, probe: 'SCHOOL_BRIDGE_AUTHENTICATED'}
);
assert.strictEqual(bridgeHttpGoogleReads, 0);
assert.strictEqual(bridgeHttpMutationCalls, 0);
assert.deepStrictEqual(
  JSON.parse(bridgePost({secret: 'bridge-secret', action: 'collect_source', contract_version: 2}).text),
  {ok: false, contract_version: 1, code: 'UNSUPPORTED_CONTRACT_VERSION', error: 'Unsupported collect_source contract version.'}
);
assert.strictEqual(bridgeHttpGoogleReads, 0);
assert.deepStrictEqual(
  JSON.parse(bridgePost({secret: 'bridge-secret', action: 'syncSccLiteBridge', contract_version: 1}).text),
  {ok: false, contract_version: 1, code: 'UNSUPPORTED_ACTION', error: 'Use the collect_source or probe_auth action.'}
);
assert.strictEqual(bridgeHttpGoogleReads, 0);
const bridgeHttpResult = JSON.parse(bridgePost({
  secret: 'bridge-secret',
  action: 'collect_source',
  contract_version: 1,
  target: {source_id: 'school-source', section_id: 'physics-section', file_id: 'teacher-file', source_type: 'DOC'},
}).text);
assert.strictEqual(bridgeHttpResult.ok, true);
assert.strictEqual(bridgeHttpResult.items.length, 1);
assert.strictEqual(bridgeHttpGoogleReads, 1, 'collect_source must read the requested Google source exactly once');
assert.strictEqual(bridgeHttpMutationCalls, 0, 'collect_source must not touch SCC storage, health, locks, or the retired storage');


console.log('Read-only SCHOOL provider tests passed.');
