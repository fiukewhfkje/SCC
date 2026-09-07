const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function formatDate(date, timeZone, pattern) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  if (pattern === 'yyyy') return parts.year;
  if (pattern === 'M') return String(Number(parts.month));
  if (pattern === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
  if (pattern === "yyyy-MM-dd'T'HH:mm:ss'Z'") {
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`;
  }
  throw new Error(`Unsupported test format: ${pattern}`);
}

function loadHooks(file, hookName, overrides = {}) {
  const context = Object.assign({
    console,
    Utilities: {
      formatDate,
      getUuid: () => '11111111-2222-3333-4444-555555555555',
      Charset: {UTF_8: 'UTF_8'},
      DigestAlgorithm: {SHA_256: 'SHA_256'},
      computeDigest: (_algorithm, value) => Array.from(crypto.createHash('sha256').update(String(value), 'utf8').digest()),
    },
  }, overrides);
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context[hookName];
}

function tableRow(tableId, rowIndex, cells) {
  return {
    kind: 'DOC_TABLE_ROW', tableId, rowIndex, cells,
    anchor: '', text: cells.join('\t'),
  };
}

function byDate(units) {
  return Object.fromEntries(units.map((unit) => [unit.date, unit.text]));
}

const root = path.resolve(__dirname, '..');
const now = new Date('2026-08-22T16:00:00Z');
let manualLockHeld = false;
const home = loadHooks(path.join(root, 'SCC_Lite_Main.gs'), 'SCC_LITE_TEST_HOOKS', {
  LockService: {
    getUserLock: () => ({
      tryLock: () => {
        if (manualLockHeld) return false;
        manualLockHeld = true;
        return true;
      },
      releaseLock: () => { manualLockHeld = false; },
    }),
    getScriptLock: () => ({
      tryLock: () => {
        if (manualLockHeld) return false;
        manualLockHeld = true;
        return true;
      },
      releaseLock: () => { manualLockHeld = false; },
    }),
  },
});
const bridge = loadHooks(path.join(root, 'SCC_Lite_Bridge.gs'), 'SCC_LITE_BRIDGE_TEST_HOOKS');
assert.strictEqual(bridge.notifySqliteMirror, undefined, 'retired SCHOOL refresh must not notify a Google snapshot mirror');
let schoolProbeCalls = 0;
const restrictedHome = loadHooks(path.join(root, 'SCC_Lite_Main.gs'), 'SCC_LITE_TEST_HOOKS', {
  DocumentApp: { openById: () => { schoolProbeCalls += 1; throw new Error('Action not allowed'); } },
});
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
assert.strictEqual(bridgeHttpMutationCalls, 0, 'collect_source must not touch SCC storage, health, locks, or the legacy mirror');

const outboundRequests = [];
let outboundLockHeld = false;
const outboundBridge = loadHooks(path.join(root, 'SCC_Lite_Bridge.gs'), 'SCC_LITE_BRIDGE_TEST_HOOKS', {
  PropertiesService: {getScriptProperties: () => ({getProperty: () => 'bridge-secret'})},
  LockService: {getScriptLock: () => ({
    tryLock: () => { outboundLockHeld = true; return true; },
    releaseLock: () => { outboundLockHeld = false; },
  })},
  UrlFetchApp: {fetch: (url, options) => {
    outboundRequests.push({url, options});
    const request = JSON.parse(options.payload);
    const body = request.action === 'targets'
      ? {ok: true, contract_version: 1, targets: [{source_id: 'school-source', section_id: 'calc', file_id: 'current-calc-doc', source_type: 'DOC'}]}
      : {ok: true, contract_version: 1, status: 'APPLIED', source_id: 'school-source'};
    return {getResponseCode: () => 200, getContentText: () => JSON.stringify(body)};
  }},
  DocumentApp: {
    ElementType: {TABLE: 'TABLE', PARAGRAPH: 'PARAGRAPH', LIST_ITEM: 'LIST_ITEM'},
    openById: (fileId) => ({
      getName: () => `Current Calc ${fileId}`,
      getTabs: () => [],
      getBody: () => ({
        getNumChildren: () => 1,
        getChild: () => ({getType: () => 'PARAGRAPH', asText: () => ({getText: () => '2026-09-07 Limits practice'})}),
      }),
    }),
  },
});
assert.deepStrictEqual(JSON.parse(JSON.stringify(outboundBridge.collectOutbound())), {
  ok: true, status: 'COMPLETED', results: [{source_id: 'school-source', status: 'APPLIED'}],
});
assert.strictEqual(outboundLockHeld, false);
assert.strictEqual(outboundRequests.length, 2);
assert.ok(outboundRequests.every((entry) => entry.url.includes('/internal/school-source-collector')));
assert.ok(outboundRequests.every((entry) => entry.options.headers.Authorization === 'Bearer bridge-secret'));
assert.strictEqual(JSON.parse(outboundRequests[1].options.payload).payload.provider_metadata.file_id, 'current-calc-doc');
assert.ok(!outboundRequests.some((entry) => entry.url.includes('script.google.com')));

// SQLite-authoritative Google delivery rejects an older/equal entity generation before Sheet access.
let sqliteMirrorSheetReads = 0;
const sqliteMirrorProperties = new Map();
const sqliteMirrorHome = loadHooks(path.join(root, 'SCC_Lite_Main.gs'), 'SCC_LITE_TEST_HOOKS', {
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => sqliteMirrorProperties.get(key) || '',
      setProperty: (key, value) => sqliteMirrorProperties.set(key, value),
    }),
  },
});
const sqliteEntityKey = 'legacy_manual_done:phase6:fixture';
sqliteMirrorProperties.set(sqliteMirrorHome.sqliteManualPropertyKey(sqliteEntityKey), '7');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(sqliteMirrorHome.applySqliteManualState({getSheetByName() { sqliteMirrorSheetReads += 1; }}, {
    generation: 7,
    entity_key: sqliteEntityKey,
    domain: 'legacy_manual_done',
    state: {item_key: 'phase6:fixture', done: true},
  }))),
  {status: 'STALE_REJECTED', generation: 7, entity_key: sqliteEntityKey}
);
assert.strictEqual(sqliteMirrorSheetReads, 0);

// The lock-free snapshot is accepted only when two independent normalized reads match.
let consistentReads = 0;
const consistentSnapshot = home.buildConsistentSqliteSnapshot(
  () => { consistentReads += 1; return { generation: 4, rows: [{ id: 'stable' }] }; },
  (value) => JSON.stringify(value),
  '2026-08-28T12:00:00.000Z'
);
assert.strictEqual(consistentReads, 2);
assert.strictEqual(consistentSnapshot.consistency, 'DOUBLE_READ_MATCH');
assert.strictEqual(consistentSnapshot.source_hash, JSON.stringify({ generation: 4, rows: [{ id: 'stable' }] }));
assert.throws(
  () => {
    let generation = 4;
    home.buildConsistentSqliteSnapshot(
      () => ({ generation: generation++ }),
      (value) => JSON.stringify(value),
      '2026-08-28T12:00:00.000Z'
    );
  },
  /Source changed during snapshot; retry/
);
let retryReads = 0;
assert.doesNotThrow(() => home.buildConsistentSqliteSnapshot(
  () => { retryReads += 1; return { generation: 6 }; },
  (value) => JSON.stringify(value),
  '2026-08-28T12:01:00.000Z'
));
assert.strictEqual(retryReads, 2);

// A post-write snapshot failure remains telemetry-only and preserves the confirmed Google result.
const responseHome = loadHooks(path.join(root, 'SCC_Lite_Main.gs'), 'SCC_LITE_TEST_HOOKS', {
  ContentService: {
    MimeType: {JSON: 'application/json'},
    createTextOutput: (text) => ({text, setMimeType() { return this; }}),
  },
});
const degradedMutationResponse = JSON.parse(responseHome.mutationResponse({}, {
  operation: 'set_work_status', status: 'DONE', changed: true,
}).text);
assert.strictEqual(degradedMutationResponse.ok, true);
assert.strictEqual(degradedMutationResponse.result.status, 'DONE');
assert.match(degradedMutationResponse.mirror_snapshot_error, /getSheetByName/);
const deferredMutationResponse = JSON.parse(responseHome.mutationResponse({}, {
  operation: 'set_manual_note', changed: false,
}, 'deferred_sqlite_mirror').text);
assert.strictEqual(deferredMutationResponse.ok, true);
assert.strictEqual(deferredMutationResponse.mirror_delivery, 'WORKER_WAIT_UNTIL');
assert.strictEqual(Object.hasOwn(deferredMutationResponse, 'mirror_snapshot'), false);

// Row-per-date Doc table: the Date column, not weekday prose, is authoritative.
const csaBlocks = [
  tableRow('csa', 0, ['Day', 'Date', 'Lesson & Activities', 'Exit Ticket/Homework']),
  tableRow('csa', 1, ['Th', '8/20', 'AP CS A Multiple Choice Assessment', 'Turn in your signed acceptable use policy; assignment due Monday, 8/24/26']),
  tableRow('csa', 2, ['F', '8/21', 'AP CS A Free Response Question Assessment', '']),
  tableRow('csa', 3, ['M', '08/24', 'What is Java? How do I use Eclipse?', 'Code Notebook: Layout of A Java Program']),
  tableRow('csa', 4, ['Tu', '08/25', 'Intro to Eclipse with Debugging Exercise', 'WS 1.2 Debugging']),
];
const csa = byDate(home.extractStructuralUnits({ googleType: 'DOC', blocks: csaBlocks }, now));
assert.deepStrictEqual(Object.keys(csa), ['2026-08-20', '2026-08-21', '2026-08-24', '2026-08-25']);
assert.match(csa['2026-08-20'], /due Monday, 8\/24\/26/);
assert.doesNotMatch(csa['2026-08-24'], /acceptable use policy/);

// Calendar-grid Doc table: date cells pair only with the cell directly below.
const biologyBlocks = [
  tableRow('calendar', 0, ['August 2026']),
  tableRow('calendar', 1, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']),
  tableRow('calendar', 2, ['', '', '', '20 - 1st Day of School', '21']),
  tableRow('calendar', 3, ['', '', '', 'Syllabus\nSign up for Pearson\nHW: EC Introduction Pearson due 8/24', 'Chi Square Notes\nEC Introduction Pearson due 8/24; get notebook by 8/25']),
  tableRow('calendar', 4, ['24', '25', '26', '27', '28']),
  tableRow('calendar', 5, ['Work 24', 'Work 25', 'Work 26', 'Work 27', 'Work 28']),
  tableRow('calendar', 6, ['31', 'Sept 1', '2', '3', '4']),
  tableRow('calendar', 7, ['Aug 31 work', 'Sept 1 work', 'Sept 2 work', 'Sept 3 work', 'Sept 4 work']),
  tableRow('calendar', 8, ['September 2026']),
  tableRow('calendar', 9, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']),
  tableRow('calendar', 10, ['28', '29', '30', 'Oct 1', '2']),
  tableRow('calendar', 11, ['Sep 28 work', 'Sep 29 work', 'Sep 30 work', 'Oct 1 work', 'Oct 2 work']),
  tableRow('calendar', 12, ['December 2026']),
  tableRow('calendar', 13, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']),
  tableRow('calendar', 14, ['28', '29', '30', '31', 'Jan 1']),
  tableRow('calendar', 15, ['Dec 28 work', 'Dec 29 work', 'Dec 30 work', 'Dec 31 work', 'Jan 1 work']),
];
const biology = byDate(home.extractStructuralUnits({ googleType: 'DOC', blocks: biologyBlocks }, now));
assert.strictEqual(home.parseAnchorDate('August 2026', now), '');
assert.match(biology['2026-08-20'], /Syllabus/);
assert.match(biology['2026-08-21'], /due 8\/24; get notebook by 8\/25/);
for (const day of [24, 25, 26, 27, 28]) assert.ok(biology[`2026-08-${day}`]);
assert.match(biology['2026-09-01'], /Sept 1 work/);
assert.match(biology['2026-10-01'], /Oct 1 work/);
assert.match(biology['2027-01-01'], /Jan 1 work/);
assert.doesNotMatch(biology['2026-08-24'], /get notebook/);

// Later month tables inherit the calendar layout even when weekday headers are omitted.
// Spill rows use the heading month plus their consecutive rollover sequence.
const laterCalendarBlocks = [
  tableRow('calendar-signature', 0, ['November 2026']),
  tableRow('calendar-signature', 1, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']),
  tableRow('calendar-signature', 2, ['2', '3', '4', '5', '6']),
  tableRow('calendar-signature', 3, ['Nov 2 work', 'Nov 3 work', 'Nov 4 work', 'Nov 5 work', 'Nov 6 work']),
  tableRow('calendar-signature', 4, ['9', '10', '11', '12', '13']),
  tableRow('calendar-signature', 5, ['', '', '', '', '']),
  tableRow('calendar-signature', 6, ['16', '17', '18', '19', '20']),
  tableRow('calendar-signature', 7, ['Nov 16 work', 'Nov 17 work', 'Nov 18 work', 'Nov 19 work', 'Nov 20 work']),
  tableRow('december-no-header', 0, ['December 2026']),
  tableRow('december-no-header', 1, ['30', 'Dec 1', '2', '3', '4']),
  tableRow('december-no-header', 2, ['1', '2', '3', '4', '5']),
  tableRow('december-no-header', 3, ['7', '8', '9', '10', '11']),
  tableRow('december-no-header', 4, ['Dec 7 work', 'Dec 8 work', 'Dec 9 work', 'Dec 10 work', 'Dec 11 work']),
  tableRow('april-no-header', 0, ['April 2027']),
  tableRow('april-no-header', 1, ['29', '30', '31', 'Apr 1', '2']),
  tableRow('april-no-header', 2, ['Mar 29 work', 'Mar 30 work', 'Mar 31 work', 'Apr 1 work', 'Apr 2 work']),
];
const laterCalendar = byDate(home.extractStructuralUnits({ googleType: 'DOC', blocks: laterCalendarBlocks }, now));
for (const date of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']) assert.ok(laterCalendar[date]);
for (const date of ['2027-03-29', '2027-03-30', '2027-03-31', '2027-04-01', '2027-04-02']) assert.ok(laterCalendar[date]);
assert.strictEqual(laterCalendar['2026-12-05'], undefined);
assert.match(laterCalendar['2026-11-30'], /1$/);
assert.match(laterCalendar['2027-03-31'], /Mar 31 work/);
assert.ok(laterCalendar['2026-11-09']);
assert.ok(laterCalendar['2026-11-16']);

// Spreadsheet rows do not carry a prior date across headers or sheet changes.
const physicsBlocks = [
  { kind: 'SHEET_ROW', sheetName: '1st Quarter', cells: ['8/20', 'Vectors', 'Practice'], valueDates: [], anchor: '8/20', text: '[Sheet: 1st Quarter]\n8/20\tVectors\tPractice' },
  { kind: 'SHEET_ROW', sheetName: '1st Quarter', cells: ['8/21', 'Motion', 'Problems'], valueDates: [], anchor: '8/21', text: '[Sheet: 1st Quarter]\n8/21\tMotion\tProblems' },
  { kind: 'SHEET_ROW', sheetName: '1st Quarter', cells: ['8/24', 'Lab', 'Analysis'], valueDates: [], anchor: '8/24', text: '[Sheet: 1st Quarter]\n8/24\tLab\tAnalysis' },
  { kind: 'SHEET_ROW', sheetName: '2nd Quarter', cells: ['Date', 'Classwork', 'Homework', 'Quiz/Test'], valueDates: [], anchor: 'Date', text: '[Sheet: 2nd Quarter]\nDate\tClasswork\tHomework\tQuiz/Test' },
];
const physics = byDate(home.extractStructuralUnits({ googleType: 'SHEET', blocks: physicsBlocks }, now));
assert.deepStrictEqual(Object.keys(physics), ['2026-08-20', '2026-08-21', '2026-08-24']);
assert.doesNotMatch(physics['2026-08-24'], /2nd Quarter|Quiz\/Test/);

// Successful section refresh fully replaces that section; invalid input is non-mutating.
const preservedManualNote = 'Teacher note stays raw.\nSecond line stays attached.';
const oldRows = ['2026-08-20', '2026-08-21', '2026-08-24'].map((date) => ({
  section_id: 'A', date, text: `old ${date}`,
  ...(date === '2026-08-21' ? { ManualNote: preservedManualNote } : {}),
}))
  .concat([{ section_id: 'B', date: '2026-08-20', text: 'other section' }]);
const newRows = ['2026-08-21', '2026-08-25'].map((date) => ({ section_id: 'A', date, text: `new ${date}` }));
const snapshot = home.buildSectionSnapshot(oldRows, 'A', newRows);
assert.deepStrictEqual(snapshot.filter((row) => row.section_id === 'A').map((row) => row.date), ['2026-08-21', '2026-08-25']);
assert.strictEqual(snapshot.find((row) => row.date === '2026-08-21').ManualNote, preservedManualNote);
assert.strictEqual(snapshot.filter((row) => row.section_id === 'B').length, 1);
const beforeFailure = JSON.stringify(oldRows);
assert.throws(() => home.buildSectionSnapshot(oldRows, 'A', [{ section_id: 'A', date: 'bad', text: 'partial' }]));
assert.strictEqual(JSON.stringify(oldRows), beforeFailure);

// Bridge uses the same generic row detector and replacement semantics.
assert.deepStrictEqual(
  Object.keys(byDate(bridge.extractStructuralUnits({ googleType: 'DOC', blocks: csaBlocks }, now))),
  ['2026-08-20', '2026-08-21', '2026-08-24', '2026-08-25']
);
const bridgeCalendar = byDate(bridge.extractStructuralUnits({ googleType: 'DOC', blocks: biologyBlocks }, now));
assert.match(bridgeCalendar['2026-08-21'], /get notebook by 8\/25/);
assert.match(bridgeCalendar['2027-01-01'], /Jan 1 work/);
const bridgeLaterCalendar = byDate(bridge.extractStructuralUnits({ googleType: 'DOC', blocks: laterCalendarBlocks }, now));
assert.ok(bridgeLaterCalendar['2026-11-30']);
assert.ok(bridgeLaterCalendar['2027-04-02']);
assert.strictEqual(bridgeLaterCalendar['2026-12-05'], undefined);
assert.deepStrictEqual(
  Object.keys(byDate(bridge.extractStructuralUnits({ googleType: 'SHEET', blocks: physicsBlocks }, now))),
  ['2026-08-20', '2026-08-21', '2026-08-24']
);
assert.deepStrictEqual(
  bridge.buildSectionSnapshot(oldRows, 'A', newRows).filter((row) => row.section_id === 'A').map((row) => row.date),
  ['2026-08-21', '2026-08-25']
);
assert.strictEqual(
  bridge.buildSectionSnapshot(oldRows, 'A', newRows).find((row) => row.date === '2026-08-21').ManualNote,
  preservedManualNote
);

// A weekly bridge table without an explicit Date header is recognized by its date-bearing column.
const calcBlocks = [
  tableRow('weekly', 0, ['Monday 8/24', 'Limits review', 'Problem set']),
  tableRow('weekly', 1, ['Tuesday 8/25', 'Derivative review', 'Worksheet']),
  tableRow('weekly', 2, ['Wednesday 8/26', 'Applications', 'Practice']),
];
assert.deepStrictEqual(
  Object.keys(byDate(bridge.extractStructuralUnits({ googleType: 'DOC', blocks: calcBlocks }, now))),
  ['2026-08-24', '2026-08-25', '2026-08-26']
);

// Weekend rotation selects a clear next weekly period after the old one expires.
const previous = {
  enabled: true, source_url: 'https://docs.google.com/document/d/oldWeek/edit',
  source_type: 'DOC', source_title: 'Week 1: 8/17-8/21', owner: 'SCHOOL',
};
const rotation = home.selectSource([
  { google_url: previous.source_url, google_file_id: 'oldWeek', google_type: 'DOC', title: previous.source_title, schoology_path: 'Weekly Schedule', order: 1 },
  { google_url: 'https://docs.google.com/document/d/newWeek/edit', google_file_id: 'newWeek', google_type: 'DOC', title: 'Week 2: 8/24-8/28', schoology_path: 'Weekly Schedule', order: 2 },
], previous, now);
assert.strictEqual(rotation.candidate.google_file_id, 'newWeek');

// The same generic selector advances on Monday, then repeats for Week 3.
const monday = new Date('2026-08-24T16:00:00Z');
const mondayRotation = home.selectSource([
  { google_url: previous.source_url, google_file_id: 'oldWeek', google_type: 'DOC', title: previous.source_title, schoology_path: 'Weekly Schedule', order: 1 },
  { google_url: 'https://docs.google.com/document/d/newWeek/edit', google_file_id: 'newWeek', google_type: 'DOC', title: 'Week 2: 8/24-8/28', schoology_path: 'Weekly Schedule', order: 2 },
], previous, monday);
assert.strictEqual(mondayRotation.candidate.google_file_id, 'newWeek');

// Exact production metadata discovered from the Calc Schoology pages endpoint.
const productionCalcPrevious = {
  enabled: true, source_url: 'https://docs.google.com/document/d/fixtureCalcPreviousDocIdPlaceholder000002/edit',
  source_type: 'DOC', source_title: 'Week 1: 8/17 - 8/21', owner: 'SCHOOL',
};
const normalizedProductionWeek2 = home.normalizeGoogleUrl(
  'https://docs.google.com/document/d/fixtureCalcWeek2DocumentIdPlaceholder0001/preview?ouid=000000000000000000000'
);
assert.strictEqual(normalizedProductionWeek2.fileId, 'fixtureCalcWeek2DocumentIdPlaceholder0001');
assert.strictEqual(normalizedProductionWeek2.googleType, 'DOC');
const productionCalcRotation = home.selectSource([
  { google_url: productionCalcPrevious.source_url, google_file_id: 'fixtureCalcPreviousDocIdPlaceholder000002', google_type: 'DOC', title: 'Week 1: 8/17 - 8/21', schoology_path: 'Unit 1: Limits and Continuity / Week 1: 8/17 - 8/21', order: 19 },
  { google_url: 'https://docs.google.com/document/d/fixtureCalcWeek2DocumentIdPlaceholder0001/edit', google_file_id: 'fixtureCalcWeek2DocumentIdPlaceholder0001', google_type: 'DOC', title: 'Week 2: 8/24 - 8/28', schoology_path: 'Unit 1: Limits and Continuity / Week 2: 8/24 - 8/28', order: 20 },
], productionCalcPrevious, new Date('2026-08-24T19:31:48Z'));
assert.strictEqual(productionCalcRotation.candidate.google_file_id, 'fixtureCalcWeek2DocumentIdPlaceholder0001');
assert.strictEqual(productionCalcRotation.candidate.score, 122);
const repeatedMondaySelection = home.selectSource([
  { google_url: 'https://docs.google.com/document/d/newWeek/edit', google_file_id: 'newWeek', google_type: 'DOC', title: 'Week 2: 8/24-8/28', schoology_path: 'Weekly Schedule', order: 2 },
], {
  enabled: true, source_url: 'https://docs.google.com/document/d/newWeek/edit',
  source_type: 'DOC', source_title: 'Week 2: 8/24-8/28', owner: 'SCHOOL',
}, monday);
assert.strictEqual(repeatedMondaySelection.candidate.google_file_id, 'newWeek');
const week2Target = {
  enabled: true, source_url: mondayRotation.candidate.google_url,
  source_type: 'DOC', source_title: mondayRotation.candidate.title, owner: 'SCHOOL',
};
const week3Monday = new Date('2026-08-31T16:00:00Z');
const week3Rotation = home.selectSource([
  { google_url: week2Target.source_url, google_file_id: 'newWeek', google_type: 'DOC', title: week2Target.source_title, schoology_path: 'Weekly Schedule', order: 1 },
  { google_url: 'https://docs.google.com/document/d/week3/edit', google_file_id: 'week3', google_type: 'DOC', title: 'Week 3: 8/31-9/4', schoology_path: 'Weekly Schedule', order: 2 },
], week2Target, week3Monday);
assert.strictEqual(week3Rotation.candidate.google_file_id, 'week3');

// A future source may coexist without displacing the still-current source early.
const postedEarly = home.selectSource([
  { google_url: week2Target.source_url, google_file_id: 'newWeek', google_type: 'DOC', title: week2Target.source_title, schoology_path: 'Weekly Schedule', order: 1 },
  { google_url: 'https://docs.google.com/document/d/week3/edit', google_file_id: 'week3', google_type: 'DOC', title: 'Week 3: 8/31-9/4', schoology_path: 'Weekly Schedule', order: 2 },
], week2Target, new Date('2026-08-27T16:00:00Z'));
assert.strictEqual(postedEarly.candidate.google_file_id, 'newWeek');

// Quarterly rollover uses the same generic scoring rather than a CSA exception.
const quarter1 = {
  enabled: true, source_url: 'https://docs.google.com/document/d/q1/edit',
  source_type: 'DOC', source_title: 'AP CSA Quarter #1 Syllabus', owner: 'HOME',
};
const quarterRotation = home.selectSource([
  { google_url: quarter1.source_url, google_file_id: 'q1', google_type: 'DOC', title: quarter1.source_title, schoology_path: 'Course Information', order: 1 },
  { google_url: 'https://docs.google.com/document/d/q2/edit', google_file_id: 'q2', google_type: 'DOC', title: 'AP CSA Quarter #2 Syllabus', schoology_path: 'Course Information', order: 2 },
], quarter1, new Date('2026-11-02T17:00:00Z'));
assert.strictEqual(quarterRotation.candidate.google_file_id, 'q2');

// Updating a Schoology material to a new document ID does not pin the vanished ID.
const replacedDocument = home.selectSource([
  { google_url: 'https://docs.google.com/document/d/q1replacement/edit', google_file_id: 'q1replacement', google_type: 'DOC', title: quarter1.source_title, schoology_path: 'Course Information', order: 1 },
], quarter1, monday);
assert.strictEqual(replacedDocument.candidate.google_file_id, 'q1replacement');

// A course can start without a source and adopt a reasonably named dated source later.
assert.strictEqual(home.selectSource([], null, monday).candidate, null);
const firstSource = home.selectSource([
  { google_url: 'https://docs.google.com/spreadsheets/d/statsFirst/edit', google_file_id: 'statsFirst', google_type: 'SHEET', title: 'Class Materials 8/24 through 8/28', schoology_path: 'Resources', order: 1 },
], null, monday);
assert.strictEqual(firstSource.candidate.google_file_id, 'statsFirst');

// Rediscovery is stable and keeps one record per Google file ID.
const deduped = home.dedupeCandidates([
  { google_file_id: 'same', title: 'Link', schoology_path: 'Resources', order: 1 },
  { google_file_id: 'same', title: 'Weekly Schedule', schoology_path: 'Resources / Weekly Schedule', order: 2 },
]);
assert.strictEqual(deduped.length, 1);
assert.strictEqual(deduped[0].title, 'Weekly Schedule');

// Optional ManualDone metadata survives omitted fields, and access classification is narrow.
assert.strictEqual(home.optionalManualValue({}, 'title', { title: 'Keep me' }, 500), 'Keep me');
assert.strictEqual(home.isGoogleAccessDenied(new Error('You do not have permission to access this document')), true);
assert.strictEqual(home.isGoogleAccessDenied(new Error('Action not allowed')), true);
assert.strictEqual(home.isGoogleAccessDenied(new Error('Service invoked too many times')), false);
assert.strictEqual(restrictedHome.classifyGoogleAccess({
  google_file_id: 'schoolOwned', google_type: 'DOC',
}).owner, 'SCHOOL');
const probesBeforeRotation = schoolProbeCalls;
const inheritedSchoolAccess = restrictedHome.resolveGoogleAccess({
  google_file_id: 'schoolWeek2', google_type: 'DOC',
}, productionCalcPrevious, false);
assert.strictEqual(inheritedSchoolAccess.owner, 'SCHOOL');
assert.strictEqual(inheritedSchoolAccess.sourceType, 'DOC');
assert.strictEqual(schoolProbeCalls, probesBeforeRotation);

// Ambiguous document layouts fail rather than guessing and therefore never reach commit.
assert.throws(() => home.extractStructuralUnits({
  googleType: 'DOC',
  blocks: [{ kind: 'DOC_PARAGRAPH', anchor: 'Homework overview', text: 'Bring a notebook tomorrow.' }],
}, now), /Unsupported or ambiguous/);

// Teacher prose remains raw model-facing evidence, including independent tasks and non-homework caveats.
const adversarialRaw = home.extractDatedUnits([{
  anchor: '8/23/2026',
  text: '  Read chapter 1;\tfinish questions 2–4, bring “lab” notebook by Tuesday.\nOptional: extra credit 🧪\nIn class only: microscopy activity.  ',
}], now);
assert.strictEqual(adversarialRaw.length, 1);
assert.match(adversarialRaw[0].text, /Read chapter 1; finish questions 2–4/);
assert.match(adversarialRaw[0].text, /Optional: extra credit 🧪/);
assert.match(adversarialRaw[0].text, /In class only/);
assert.strictEqual(
  JSON.stringify(bridge.extractDatedUnits([{ anchor: '8/23/2026', text: adversarialRaw[0].text }], now)),
  JSON.stringify(adversarialRaw)
);

// Exact duplicate extraction blocks collapse, while changed reminders and different anchor dates remain visible.
const repeatedEvidence = [
  { date: '2026-08-23', text: 'Finish lab report.' },
  { date: '2026-08-23', text: 'Finish lab report.' },
  { date: '2026-08-23', text: 'Reminder: finish lab report tonight.' },
  { date: '2026-08-24', text: 'Finish lab report.' },
];
const combinedEvidence = home.combineDatedUnits(repeatedEvidence);
assert.strictEqual((combinedEvidence[0].text.match(/Finish lab report\./g) || []).length, 1);
assert.match(combinedEvidence[0].text, /Reminder:/);
assert.strictEqual(combinedEvidence.length, 2);
assert.strictEqual(JSON.stringify(bridge.combineDatedUnits(repeatedEvidence)), JSON.stringify(combinedEvidence));

// An ownership transition selects one complete newest snapshot, not a union with stale dates.
const homeCache = [
  { section_id: 'A', date: '2026-08-23', text: 'old home 23', last_success_at: '2026-08-23T10:00:00Z' },
  { section_id: 'A', date: '2026-08-24', text: 'old home 24', last_success_at: '2026-08-23T10:00:00Z' },
  { section_id: 'B', date: '2026-08-23', text: 'home only', last_success_at: '2026-08-23T10:00:00Z' },
];
const schoolCache = [
  { section_id: 'A', date: '2026-08-22', text: 'new school 22', last_success_at: '2026-08-23T11:00:00Z', ManualNote: preservedManualNote },
  { section_id: 'A', date: '2026-08-23', text: 'new school 23', last_success_at: '2026-08-23T11:00:00Z' },
];
const selectedCache = home.selectCurrentSourceRows(homeCache, schoolCache);
assert.strictEqual(
  JSON.stringify(selectedCache.filter((row) => row.section_id === 'A').map((row) => row.text)),
  JSON.stringify(['new school 22', 'new school 23'])
);
assert.strictEqual(selectedCache.some((row) => row.text === 'old home 24'), false);
assert.strictEqual(selectedCache.some((row) => row.text === 'home only'), true);
assert.ok(selectedCache.filter((row) => row.section_id === 'A').every((row) => row.cache_owner === 'SCHOOL'));
assert.ok(selectedCache.filter((row) => row.section_id === 'B').every((row) => row.cache_owner === 'HOME'));
assert.strictEqual(
  home.sourceContextRow(selectedCache.find((row) => row.section_id === 'A')).source_ref,
  'SCCSRC1|SCHOOL|A|2026-08-22'
);
assert.strictEqual(home.sourceRef('HOME', 'section with spaces', '2026-08-24'), 'SCCSRC1|HOME|section%20with%20spaces|2026-08-24');
assert.strictEqual(
  JSON.stringify(home.parseSourceRef('SCCSRC1|HOME|section%20with%20spaces|2026-08-24')),
  JSON.stringify({ owner: 'HOME', section_id: 'section with spaces', date: '2026-08-24' })
);
assert.throws(() => home.parseSourceRef('SCCSRC1|OTHER|A|2026-08-22'), /Malformed source_ref/);
const corruptNewerCache = schoolCache.concat([
  { section_id: 'A', date: 'not-a-date', text: 'corrupt row', last_success_at: '2026-08-23T11:00:00Z' },
]);
assert.strictEqual(
  JSON.stringify(home.selectCurrentSourceRows(homeCache, corruptNewerCache)
    .filter((row) => row.section_id === 'A').map((row) => row.text)),
  JSON.stringify(['old home 23', 'old home 24'])
);
const tiedSchoolCache = schoolCache.map((row) => Object.assign({}, row, {
  last_success_at: '2026-08-23T10:00:00Z',
}));
assert.strictEqual(
  home.selectCurrentSourceRows(homeCache, tiedSchoolCache)
    .filter((row) => row.section_id === 'A')[0].text,
  'old home 23'
);
assert.strictEqual(
  home.sourceContextRow(schoolCache[0]).last_success_at,
  '2026-08-23T11:00:00Z'
);
assert.strictEqual(home.sourceContextRow(schoolCache[0]).manual_note, preservedManualNote);
assert.strictEqual(
  home.sourceContextRow(Object.assign({}, schoolCache[0], {
    last_success_at: new Date('2026-08-23T11:00:00Z'),
  })).last_success_at,
  '2026-08-23T11:00:00Z'
);
const sheetDate = new Date('2026-08-23T16:00:00Z');
const sheetDateRow = {
  section_id: 'C', date: sheetDate, text: 'date from getValues',
  last_success_at: '2026-08-23T11:00:00Z',
};
const normalizedSheetDateRows = home.selectCurrentSourceRows([sheetDateRow], []);
assert.strictEqual(normalizedSheetDateRows[0].date, '2026-08-23');
assert.strictEqual(sheetDateRow.date, sheetDate);

// Background jobs materialize compact health state inside the cache sheets.
// A normal context read reuses those already-required sheet reads and never
// opens SourceTargets or _System.
const healthCalcTarget = {
  enabled: true, section_id: 'calc', course_name: 'Calculus', owner: 'SCHOOL',
  source_type: 'DOC', source_title: 'Current Calculus Schedule',
  source_url: 'https://docs.google.com/document/d/currentCalc/edit',
};
const healthStatsTarget = {
  enabled: true, section_id: 'stats', course_name: 'Statistics', owner: '',
  source_type: '', source_title: '', source_url: '',
};
const recordedAt = new Date();
const homeHealthRows = home.replaceHealthStateRow([], {
  version: 1,
  targets: [healthCalcTarget, healthStatsTarget],
  system: {
    source_discovery_last_attempt: recordedAt.toISOString(),
    source_discovery_status: 'OK',
    source_discovery_last_error: '',
    home_cache_last_attempt: recordedAt.toISOString(),
    home_cache_status: 'NO_HOME_SOURCES',
    home_cache_last_error: '',
  },
}, recordedAt);
const schoolHealthRows = bridge.replaceHealthStateRow([], {
  school_cache_last_attempt: recordedAt.toISOString(),
  school_cache_status: 'OK',
  school_cache_last_error: '',
}, recordedAt);
const combinedHealthState = home.combineCachedHealthState(homeHealthRows, schoolHealthRows);
assert.strictEqual(combinedHealthState.hasHomeState, true);
assert.strictEqual(combinedHealthState.hasSchoolState, true);
assert.strictEqual(combinedHealthState.targets.length, 2);
assert.strictEqual(combinedHealthState.system.source_discovery_status, 'OK');
assert.strictEqual(combinedHealthState.system.school_cache_status, 'OK');
assert.strictEqual(home.readCachedHealthState([{ section_id: '', course_name: '__SCC_SOURCE_HEALTH_V1__', text: '{bad' }]).found, false);
assert.strictEqual(home.selectCurrentSourceRows(homeHealthRows, schoolHealthRows).length, 0);

const cacheHeader = ['section_id', 'course_name', 'date', 'source_title', 'source_url', 'text', 'last_success_at', 'ManualNote'];
const manualHeader = ['item_key', 'done', 'marked_at', 'note', 'course_name', 'title'];
function tableSheet(name, header, rows) {
  const values = [header].concat(rows.map((row) => header.map((key) => row[key] ?? '')));
  return {
    getName: () => name,
    getLastRow: () => values.length,
    getRange: (startRow, startColumn, rowCount, columnCount) => {
      const selected = values.slice(startRow - 1, startRow - 1 + rowCount)
        .map((row) => row.slice(startColumn - 1, startColumn - 1 + columnCount));
      return {
        getValues: () => selected,
        getDisplayValues: () => selected.map((row) => row.map(String)),
      };
    },
  };
}

function mutableTableSheet(name, header, rows) {
  const values = [header.slice()].concat(rows.map((row) => header.map((key) => row[key] ?? '')));
  const writes = [];
  function ensureRow(rowNumber) {
    while (values.length < rowNumber) values.push(Array(header.length).fill(''));
  }
  return {
    values,
    writes,
    getName: () => name,
    getLastRow: () => values.length,
    getRange: (row, column, rowCount = 1, columnCount = 1) => ({
      getValues: () => values.slice(row - 1, row - 1 + rowCount)
        .map((source) => source.slice(column - 1, column - 1 + columnCount)),
      getDisplayValues: () => values.slice(row - 1, row - 1 + rowCount)
        .map((source) => source.slice(column - 1, column - 1 + columnCount).map(String)),
      setValues: (next) => {
        writes.push({ row, column, rowCount, columnCount, values: next.map((entry) => entry.slice()) });
        next.forEach((source, rowIndex) => {
          ensureRow(row + rowIndex);
          source.forEach((value, columnIndex) => { values[row - 1 + rowIndex][column - 1 + columnIndex] = value; });
        });
      },
      setValue: (value) => {
        writes.push({ row, column, rowCount: 1, columnCount: 1, values: [[value]] });
        ensureRow(row);
        values[row - 1][column - 1] = value;
      },
      getValue: () => values[row - 1]?.[column - 1] ?? '',
      getDisplayValue: () => {
        const value = String(values[row - 1]?.[column - 1] ?? '');
        return value.startsWith("'=") || value.startsWith("''") ? value.slice(1) : value;
      },
    }),
  };
}
const todayForHotPath = formatDate(recordedAt, 'America/New_York', 'yyyy-MM-dd');
const schoolCacheWithHealth = schoolHealthRows.concat([{
  section_id: 'calc', course_name: 'Calculus', date: todayForHotPath,
  source_title: healthCalcTarget.source_title, source_url: healthCalcTarget.source_url,
  text: 'Limits and homework', last_success_at: recordedAt, ManualNote: preservedManualNote,
}]);
const contextSheetReads = [];
const coursesHeader = ['enabled', 'course_name', 'section_id', 'course_id', 'section_title', 'notes'];
const hotPathSheets = {
  Courses: tableSheet('Courses', coursesHeader, [
    { enabled: true, course_name: 'Calculus', section_id: 'calc', course_id: 'course-calc' },
  ]),
  HomeSourceCache: tableSheet('HomeSourceCache', cacheHeader, homeHealthRows),
  SchoolSourceCache: tableSheet('SchoolSourceCache', cacheHeader, schoolCacheWithHealth),
  ManualDone: tableSheet('ManualDone', manualHeader, []),
};
const hotPathContext = home.buildContext({
  getSheetByName: (name) => {
    contextSheetReads.push(name);
    if (name === 'SourceTargets' || name === '_System') {
      throw new Error(`hot path must not read ${name}`);
    }
    return hotPathSheets[name];
  },
}, todayForHotPath, todayForHotPath);
assert.deepStrictEqual(contextSheetReads, ['Courses', 'HomeSourceCache', 'SchoolSourceCache', 'ManualDone']);
assert.strictEqual(JSON.stringify(hotPathContext.configured_courses), JSON.stringify([
  { course_name: 'Calculus', section_id: 'calc', course_id: 'course-calc' },
]));
assert.strictEqual(hotPathContext.source_context.length, 1);
assert.match(hotPathContext.source_context[0].text, /Limits and homework/);
assert.strictEqual(hotPathContext.source_context[0].manual_note, preservedManualNote);
assert.strictEqual(hotPathContext.source_context[0].source_ref, 'SCCSRC1|SCHOOL|calc|' + todayForHotPath);
assert.strictEqual(hotPathContext.source_health.find((row) => row.section_id === 'calc').status, 'FRESH');
assert.strictEqual(hotPathContext.source_health.find((row) => row.section_id === 'stats').status, 'NO_SOURCE');
assert.strictEqual(hotPathContext.source_system.school_cache_status, 'OK');
assert.strictEqual('source_targets_read' in hotPathContext.timing_ms, false);
assert.strictEqual('source_system_read' in hotPathContext.timing_ms, false);

// The first request after deployment remains safe if the background jobs have
// not created the reserved rows yet; only that compatibility case uses the old
// health reads.
const sourceTargetsHeader = ['enabled', 'section_id', 'course_name', 'owner', 'source_type', 'source_title', 'source_url'];
const legacyContextReads = [];
const legacySheets = {
  Courses: tableSheet('Courses', coursesHeader, [
    { enabled: true, course_name: 'Calculus', section_id: 'calc', course_id: 'course-calc' },
  ]),
  HomeSourceCache: tableSheet('HomeSourceCache', cacheHeader, []),
  SchoolSourceCache: tableSheet('SchoolSourceCache', cacheHeader, [schoolCacheWithHealth[1]]),
  SourceTargets: tableSheet('SourceTargets', sourceTargetsHeader, [healthCalcTarget]),
  _System: tableSheet('_System', ['key', 'value'], [
    { key: 'school_cache_last_attempt', value: recordedAt.toISOString() },
    { key: 'school_cache_status', value: 'OK' },
    { key: 'school_cache_last_error', value: '' },
  ]),
  ManualDone: tableSheet('ManualDone', manualHeader, []),
};
const legacyContext = home.buildContext({
  getSheetByName: (name) => {
    legacyContextReads.push(name);
    return legacySheets[name];
  },
}, todayForHotPath, todayForHotPath);
assert.deepStrictEqual(legacyContextReads,
  ['Courses', 'HomeSourceCache', 'SchoolSourceCache', 'SourceTargets', '_System', 'ManualDone']);
assert.strictEqual(legacyContext.source_health[0].status, 'FRESH');

// Source health makes last-known-good fallback explicit without discarding it.
const calcTarget = {
  enabled: true, section_id: 'calc', course_name: 'Calculus', owner: 'SCHOOL',
  source_title: 'Week 2: 8/24-8/28',
  source_url: 'https://docs.google.com/document/d/week2/edit',
};
const calcWeek1Cache = [{
  section_id: 'calc', course_name: 'Calculus', date: '2026-08-21',
  source_title: 'APBC Week 1', source_url: 'https://docs.google.com/document/d/week1/edit',
  text: 'Friday work', last_success_at: '2026-08-22T20:44:39Z',
}];
const failedHealth = home.buildSourceHealth([calcTarget], calcWeek1Cache, {
  refresh_interval_minutes: 60,
  source_discovery_last_attempt: '2026-08-24T17:31:47Z',
  source_discovery_last_error: 'Calculus: Action not allowed',
  school_cache_last_attempt: '2026-08-24T17:30:00Z',
  school_cache_last_error: '',
}, '2026-08-24', new Date('2026-08-24T18:00:00Z'));
assert.strictEqual(failedHealth[0].status, 'REFRESH_FAILED');
assert.strictEqual(failedHealth[0].warning_code, 'SOURCE_REFRESH_FAILED');
assert.strictEqual(failedHealth[0].cached_source.source_url, calcWeek1Cache[0].source_url);
assert.strictEqual(failedHealth[0].current_target.source_url, calcTarget.source_url);
assert.match(failedHealth[0].warning_detail, /Action not allowed/);
assert.strictEqual(calcWeek1Cache[0].text, 'Friday work');

const pendingHealth = home.buildSourceHealth([calcTarget], calcWeek1Cache, {
  refresh_interval_minutes: 60,
  school_cache_last_attempt: '2026-08-24T17:30:00Z',
}, '2026-08-24', new Date('2026-08-24T18:00:00Z'));
assert.strictEqual(pendingHealth[0].status, 'ROLLOVER_PENDING');
assert.strictEqual(pendingHealth[0].warning_code, 'SOURCE_ROLLOVER_PENDING');

const calcWeek2Cache = [{
  section_id: 'calc', course_name: 'Calculus', date: '2026-08-24',
  source_title: 'APBC Week 2', source_url: calcTarget.source_url,
  text: 'Limits and homework', last_success_at: '2026-08-24T17:55:00Z',
}];
const recoveredHealth = home.buildSourceHealth([calcTarget], calcWeek2Cache, {
  refresh_interval_minutes: 60,
  school_cache_last_attempt: '2026-08-24T17:55:00Z',
}, '2026-08-24', new Date('2026-08-24T18:00:00Z'));
assert.strictEqual(recoveredHealth[0].status, 'FRESH');
assert.strictEqual(recoveredHealth[0].warning_code, '');
assert.match(calcWeek2Cache[0].text, /Limits/);

const staleSameTarget = Object.assign({}, calcTarget, {
  source_title: 'Current Calculus Schedule',
  source_url: calcWeek1Cache[0].source_url,
});
const staleHealth = home.buildSourceHealth([staleSameTarget], calcWeek1Cache, {
  refresh_interval_minutes: 60,
  school_cache_last_attempt: '2026-08-24T17:30:00Z',
}, '2026-08-24', new Date('2026-08-24T18:00:00Z'));
assert.strictEqual(staleHealth[0].status, 'STALE');
assert.strictEqual(staleHealth[0].warning_code, 'SOURCE_STALE');
const suspectedRollover = home.buildSourceHealth([Object.assign({}, staleSameTarget, {
  source_title: 'Week 1: 8/17-8/21',
})], calcWeek1Cache, {
  refresh_interval_minutes: 60,
  school_cache_last_attempt: '2026-08-24T17:30:00Z',
}, '2026-08-24', new Date('2026-08-24T18:00:00Z'));
assert.strictEqual(suspectedRollover[0].status, 'ROLLOVER_SUSPECTED');
assert.strictEqual(suspectedRollover[0].warning_code, 'SOURCE_ROLLOVER_SUSPECTED');

const noSourceHealth = home.buildSourceHealth([{
  enabled: true, section_id: 'stats', course_name: 'Statistics', owner: '',
  source_title: '', source_url: '',
}], [], { source_discovery_last_attempt: '2026-08-24T17:31:47Z' },
'2026-08-24', new Date('2026-08-24T18:00:00Z'));
assert.strictEqual(noSourceHealth[0].status, 'NO_SOURCE');
assert.strictEqual(noSourceHealth[0].warning_code, '');
const unavailableHealth = home.buildSourceHealth([calcTarget], [], {
  school_cache_last_attempt: '2026-08-24T17:30:00Z',
}, '2026-08-24', new Date('2026-08-24T18:00:00Z'));
assert.strictEqual(unavailableHealth[0].status, 'SOURCE_UNAVAILABLE');
assert.strictEqual(unavailableHealth[0].warning_code, 'SOURCE_UNAVAILABLE');

// A recently touched ManualDone entry moves into the retained 500-row context tail and duplicates collapse.
const crowdedManualDone = Array.from({ length: 501 }, (_, index) => ({ item_key: `item:${index}`, done: false }));
crowdedManualDone.push({ item_key: 'item:0', done: false, title: 'duplicate' });
const mergedManualDone = home.mergeManualDoneRows(crowdedManualDone, { item_key: 'item:0', done: true });
assert.strictEqual(mergedManualDone.filter((row) => row.item_key === 'item:0').length, 1);
assert.strictEqual(mergedManualDone[mergedManualDone.length - 1].item_key, 'item:0');
assert.strictEqual(mergedManualDone.slice(-500).some((row) => row.item_key === 'item:0' && row.done), true);
assert.strictEqual(
  home.mergeManualDoneRows([{ item_key: '', done: false }, { item_key: 'kept', done: false }],
    { item_key: 'new', done: true }).length,
  2
);
const repairedManualDone = home.selectManualDoneRows([
  { item_key: 'duplicate', done: true, marked_at: '2026-08-23T10:00:00Z' },
  { item_key: '', done: true, marked_at: '2026-08-23T11:00:00Z' },
  { item_key: 'corrupt', done: 'maybe', marked_at: '2026-08-23T11:00:00Z' },
  { item_key: 'duplicate', done: false, marked_at: '2026-08-23T12:00:00Z' },
]);
assert.strictEqual(repairedManualDone.length, 1);
assert.strictEqual(repairedManualDone[0].item_key, 'duplicate');
assert.strictEqual(repairedManualDone[0].done, false);
const missingDoneDoesNotOverride = home.selectManualDoneRows([
  { item_key: 'kept-true', done: true, marked_at: '2026-08-23T10:00:00Z' },
  { item_key: 'kept-true', done: '', marked_at: '2026-08-23T12:00:00Z' },
]);
assert.strictEqual(missingDoneDoesNotOverride.length, 1);
assert.strictEqual(missingDoneDoesNotOverride[0].done, true);

// Checkbox-only grid rows are not records, but disabled/unmarked records with a real key remain valid.
assert.strictEqual(home.meaningfulSheetRow(['', false, '', '', '', '']), false);
assert.strictEqual(home.meaningfulSheetRow([false, 'Course', 'section']), true);
assert.strictEqual(home.meaningfulSheetRow(['item:key', false, '', '', '', '']), true);
assert.strictEqual(bridge.meaningfulSheetRow([false, '', '', '', '', '', '']), false);
assert.strictEqual(bridge.meaningfulSheetRow([false, 'section', 'Course']), true);

// Generic reads validate the header and read the body in one Sheet value fetch.
const readCalls = { getLastRow: 0, getRange: 0, getValues: 0 };
const readValues = [
  [' item_key ', 'done'],
  ['item:read', true],
  ['', false],
];
const readSheet = {
  getName: () => 'ManualDone',
  getLastRow: () => { readCalls.getLastRow += 1; return readValues.length; },
  getRange: (row, column, rowCount, columnCount) => {
    readCalls.getRange += 1;
    assert.deepStrictEqual([row, column, rowCount, columnCount], [1, 1, readValues.length, 2]);
    return {
      getValues: () => { readCalls.getValues += 1; return readValues; },
    };
  },
};
const readObjects = home.readObjects({ getSheetByName: () => readSheet }, 'ManualDone', ['item_key', 'done']);
assert.strictEqual(JSON.stringify(readObjects), JSON.stringify([{ item_key: 'item:read', done: true }]));
assert.deepStrictEqual(readCalls, { getLastRow: 1, getRange: 1, getValues: 1 });

// Foreground ManualDone updates touch one physical row, preserve omitted metadata, and never flush.
const targetedManualSheet = mutableTableSheet('ManualDone', manualHeader, [
  { item_key: 'other', done: false, marked_at: '2026-08-20T10:00:00Z', note: 'untouched', course_name: 'Other', title: 'Other task' },
  { item_key: 'target', done: false, marked_at: '2026-08-21T10:00:00Z', note: 'keep note', course_name: 'Physics', title: 'Keep title' },
]);
const targetedManualWorkbook = { getSheetByName: (name) => name === 'ManualDone' ? targetedManualSheet : null };
const unrelatedBefore = JSON.stringify(targetedManualSheet.values[1]);
const markResult = home.upsertManualDone(targetedManualWorkbook, { item_key: 'target', done: true });
assert.strictEqual(markResult.done, true);
assert.strictEqual(markResult.row_action, 'updated');
assert.strictEqual(markResult.note, 'keep note');
assert.strictEqual(markResult.course_name, 'Physics');
assert.strictEqual(markResult.title, 'Keep title');
assert.strictEqual(JSON.stringify(targetedManualSheet.values[1]), unrelatedBefore);
assert.deepStrictEqual(targetedManualSheet.writes.map((write) => [write.row, write.rowCount, write.columnCount]), [[3, 1, 6]]);
assert.strictEqual(markResult.timing_ms.flush, 0);

const unmarkResult = home.upsertManualDone(targetedManualWorkbook, { item_key: 'target', done: false, note: '=safe' });
assert.strictEqual(unmarkResult.done, false);
assert.strictEqual(targetedManualSheet.values[2][3], "'=safe");
assert.strictEqual(targetedManualSheet.writes.at(-1).rowCount, 1);
const appendResult = home.upsertManualDone(targetedManualWorkbook, {
  item_key: 'missing', done: true, course_name: 'New course', title: 'New task', note: 'new',
});
assert.strictEqual(appendResult.row_action, 'appended');
assert.strictEqual(targetedManualSheet.values.length, 4);
assert.strictEqual(targetedManualSheet.values[3][0], 'missing');
assert.strictEqual(targetedManualSheet.values[1][0], 'other');

// Native ManualNote writes select HOME/SCHOOL from source_ref and mutate only column eight.
const homeNoteSheet = mutableTableSheet('HomeSourceCache', cacheHeader, [
  { section_id: 'physics', course_name: 'Physics', date: '2026-08-28', source_title: 'Plan', source_url: 'https://example.invalid/source', text: 'Sugar lab', last_success_at: '2026-08-27T10:00:00Z', ManualNote: '' },
]);
const schoolNoteSheet = mutableTableSheet('SchoolSourceCache', cacheHeader, [
  { section_id: 'calc', course_name: 'Calculus', date: '2026-08-29', source_title: 'Plan', source_url: 'https://example.invalid/source', text: 'Limits', last_success_at: '2026-08-27T10:00:00Z', ManualNote: 'Bring calculator.' },
]);
const noteWorkbook = { getSheetByName: (name) => ({ HomeSourceCache: homeNoteSheet, SchoolSourceCache: schoolNoteSheet }[name] || null) };
const homeEvidenceBefore = homeNoteSheet.values[1].slice(0, 7);
const setNoteResult = home.setManualNote(noteWorkbook, {
  source_ref: 'SCCSRC1|HOME|physics|2026-08-28', note: 'Both packets are due tomorrow in class.',
});
assert.strictEqual(setNoteResult.manual_note, 'Both packets are due tomorrow in class.');
assert.strictEqual(setNoteResult.changed, true);
assert.deepStrictEqual(homeNoteSheet.values[1].slice(0, 7), homeEvidenceBefore);
assert.deepStrictEqual(homeNoteSheet.writes.map((write) => [write.row, write.column]), [[2, 8]]);
assert.strictEqual(schoolNoteSheet.writes.length, 0);

const appendNoteResult = home.setManualNote(noteWorkbook, {
  source_ref: 'SCCSRC1|SCHOOL|calc|2026-08-29', note: 'Quiz Friday.',
});
assert.strictEqual(appendNoteResult.manual_note, 'Bring calculator.\nQuiz Friday.');
assert.strictEqual(appendNoteResult.changed, true);
const retryNoteResult = home.setManualNote(noteWorkbook, {
  source_ref: 'SCCSRC1|SCHOOL|calc|2026-08-29', note: '  Quiz   Friday.  ',
});
assert.strictEqual(retryNoteResult.changed, false);
assert.strictEqual(schoolNoteSheet.values[1][7], 'Bring calculator.\nQuiz Friday.');
assert.strictEqual(schoolNoteSheet.writes.length, 1);
assert.strictEqual(retryNoteResult.timing_ms.flush, 0);

assert.throws(() => home.setManualNote(noteWorkbook, {
  source_ref: 'SCCSRC1|HOME|physics|2026-02-30', note: 'Bad ref',
}), /Malformed source_ref/);
assert.throws(() => home.setManualNote(noteWorkbook, {
  source_ref: 'SCCSRC1|HOME|missing|2026-08-28', note: 'Unknown ref',
}), /Unknown source_ref/);
assert.throws(() => home.setManualNote(noteWorkbook, {
  source_ref: 'SCCSRC1|HOME|physics|2026-08-28', note: 'x'.repeat(1001),
}), /too long/);
const ambiguousSheet = mutableTableSheet('HomeSourceCache', cacheHeader, [
  { section_id: 'duplicate', date: '2026-08-28', text: 'first' },
  { section_id: 'duplicate', date: '2026-08-28', text: 'second' },
]);
assert.throws(() => home.setManualNote({ getSheetByName: () => ambiguousSheet }, {
  source_ref: 'SCCSRC1|HOME|duplicate|2026-08-28', note: 'No change',
}), /Ambiguous source_ref/);
assert.strictEqual(ambiguousSheet.writes.length, 0);
const safeNoteSheet = mutableTableSheet('HomeSourceCache', cacheHeader, [
  { section_id: 'safe', date: '2026-08-28', text: 'evidence' },
]);
const safeNoteResult = home.setManualNote({ getSheetByName: () => safeNoteSheet }, {
  source_ref: 'SCCSRC1|HOME|safe|2026-08-28', note: '=IMPORTDATA("unsafe")',
});
assert.strictEqual(safeNoteSheet.values[1][7], "'=IMPORTDATA(\"unsafe\")");
assert.strictEqual(safeNoteResult.manual_note, '=IMPORTDATA("unsafe")');

// Concurrent ManualDone updates fail before reading/writing instead of racing a full-sheet rewrite.
manualLockHeld = true;
assert.throws(() => home.upsertManualDone({
  getSheetByName: () => { throw new Error('should not reach the sheet while locked'); },
}, { item_key: 'item:concurrent', done: true }), /completion update is running/);
manualLockHeld = false;

// Date parsing rejects impossible dates and handles academic-year and leap-year boundaries.
assert.strictEqual(home.parseAnchorDate('12/31/2026', now), '2026-12-31');
assert.strictEqual(home.parseAnchorDate('1/1/2027', now), '2027-01-01');
assert.strictEqual(home.parseAnchorDate('2/29/2027', now), '');
assert.strictEqual(home.parseAnchorDate('2/29/2028', new Date('2027-09-01T16:00:00Z')), '2028-02-29');

// Oversized text is bounded deterministically without corrupting Unicode or silently omitting the truncation marker.
const longText = '🧪'.repeat(30000);
const capped = home.capContent(longText);
assert.ok(capped.length <= 49000);
assert.match(capped, /\[Content truncated at 49,000 characters\.\]$/);
const cappedBody = capped.slice(0, capped.indexOf('\n\n[Content truncated'));
assert.strictEqual(/[\uD800-\uDBFF]$/.test(cappedBody), false);
assert.strictEqual(bridge.capContent(longText), capped);

// Phase 2 exports only runtime state, excludes arbitrary prose/secrets, and
// normalizes object order so the double-read comparison is deterministic.
const sqliteSystem = home.sqliteOperationalSystemState({
  timezone: 'America/New_York',
  blackboard_ics_status: 'OK',
  blackboard_ics_ttl_seconds: 14400,
  stale_documentation: 'do not migrate',
  COLLEGE_BLACKBOARD_ICS_URL: 'https://private.invalid/bearer',
});
assert.deepStrictEqual(JSON.parse(JSON.stringify(sqliteSystem)), {
  timezone: 'America/New_York', blackboard_ics_status: 'OK', blackboard_ics_ttl_seconds: 14400,
});
assert.deepStrictEqual(
  Object.keys(home.sqliteJsonSafe({ z: 1, a: { y: 2, b: 3 } })),
  ['a', 'z'],
);
assert.deepStrictEqual(Object.keys(home.sqliteJsonSafe({ z: 1, a: { y: 2, b: 3 } }).a), ['b', 'y']);

console.log('SCC Lite focused pure-function tests: PASS');
