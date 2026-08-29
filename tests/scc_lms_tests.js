const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HEADERS = {
  LmsCourses: ['course_id', 'institution', 'course_code', 'course_name', 'term', 'lms', 'lms_course_id', 'timezone', 'active', 'notes', 'created_at', 'updated_at'],
  CourseSources: ['source_id', 'course_id', 'source_type', 'source_name', 'source_url', 'source_locator', 'refresh_mode', 'imported_at', 'last_checked_at', 'active', 'notes', 'logical_source_key', 'source_version', 'source_revision'],
  WorkItems: ['work_id', 'course_id', 'title', 'work_type', 'requirement', 'due_mode', 'due_at', 'late_until', 'canonical_status', 'primary_source_id', 'created_at', 'updated_at', 'notes', 'assessment_date', 'available_from', 'available_until'],
  WorkEvidence: ['evidence_id', 'work_id', 'course_id', 'source_id', 'source_item_id', 'observed_title', 'observed_due_at', 'source_anchor', 'source_text', 'observed_at', 'active', 'observed_assessment_date', 'observed_available_from', 'observed_available_until'],
  ManualState: ['work_id', 'status', 'status_set_at', 'due_override_at', 'requirement_override', 'title_override', 'manual_note', 'updated_at', 'updated_by'],
  Reconciliation: ['issue_id', 'course_id', 'work_id', 'source_id', 'source_item_id', 'issue_type', 'severity', 'details', 'status', 'created_at', 'resolved_at'],
  LmsDataModel: ['area', 'rule', 'notes'],
};

function formatDate(date, timeZone, pattern) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  if (pattern === "yyyy-MM-dd'T'HH:mm:ss'Z'") return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`;
  if (pattern === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
  return parts.year;
}

function loadHooks() {
  let uuid = 0;
  const context = {
    console,
    SpreadsheetApp: { flush: () => {} },
    Utilities: {
      formatDate,
      getUuid: () => `00000000-0000-0000-0000-${String(++uuid).padStart(12, '0')}`,
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      newBlob: (value) => ({ getBytes: () => Array.from(Buffer.from(String(value), 'utf8')) }),
      computeDigest: (_algorithm, bytes) => Array.from(crypto.createHash('sha256').update(Buffer.from(bytes)).digest()),
      computeHmacSha256Signature: (value, secret) => Array.from(crypto.createHmac('sha256', String(secret)).update(String(value), 'utf8').digest()),
      base64Encode: (bytes) => Buffer.from(bytes.map((byte) => byte < 0 ? byte + 256 : byte)).toString('base64'),
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'SCC_Lite_Main.gs'), 'utf8'), context);
  return { hooks: context.SCC_LITE_TEST_HOOKS, context };
}

function sheet(name, header, rows = []) {
  const values = [header.slice(), ...rows.map((row) => header.map((key) => row[key] ?? ''))];
  const ensureRow = (number) => { while (values.length < number) values.push(Array(header.length).fill('')); };
  return {
    getName: () => name,
    getLastRow: () => values.length,
    getLastColumn: () => Math.max(...values.map((row) => row.length)),
    getRange: (row, column, rowCount = 1, columnCount = 1) => ({
      getValues: () => values.slice(row - 1, row - 1 + rowCount).map((source) => source.slice(column - 1, column - 1 + columnCount)),
      getDisplayValues: () => values.slice(row - 1, row - 1 + rowCount).map((source) => source.slice(column - 1, column - 1 + columnCount).map(String)),
      getDisplayValue: () => String(values[row - 1]?.[column - 1] ?? ''),
      getValue: () => values[row - 1]?.[column - 1] ?? '',
      setValues: (next) => next.forEach((source, rowIndex) => { ensureRow(row + rowIndex); source.forEach((value, columnIndex) => { values[row - 1 + rowIndex][column - 1 + columnIndex] = value; }); }),
      setValue: (value) => { ensureRow(row); values[row - 1][column - 1] = value; },
      clearContent: () => { for (let r = row - 1; r < row - 1 + rowCount; r += 1) for (let c = column - 1; c < column - 1 + columnCount; c += 1) values[r][c] = ''; },
    }),
    appendRow: (next) => values.push(next.slice()),
    _values: values,
  };
}

function workbook(tables) {
  const sheets = new Map(Object.entries(tables));
  return {
    getSheetByName: (name) => sheets.get(name),
    insertSheet: (name) => { const created = sheet(name, HEADERS[name] || ['key', 'value']); sheets.set(name, created); return created; },
    _sheets: sheets,
  };
}

const loaded = loadHooks();
const hooks = loaded.hooks;
const courseId = 'college:psy1100:au26';
const pdfSource = 'src:college:psy1100:au26:course-calendar-pdf';
const icsSource = 'src:college:psy1100:au26:blackboard-ics';
const tables = {
  LmsCourses: sheet('LmsCourses', HEADERS.LmsCourses, [{ course_id: courseId, institution: 'Example Community College', course_code: 'PSY 1100', course_name: 'Introduction to Psychology', term: 'AU26', lms: 'Blackboard Ultra', timezone: 'America/New_York', active: true, notes: 'Preserve this note.' }]),
  CourseSources: sheet('CourseSources', HEADERS.CourseSources, [
    { source_id: pdfSource, course_id: courseId, source_type: 'COURSE_PLAN_PDF', source_name: 'PSY 1100 16-week Web Calendar AU26 Final Version.pdf', refresh_mode: 'ONCE', active: true },
    { source_id: icsSource, course_id: courseId, source_type: 'BLACKBOARD_ICS', source_name: 'Blackboard Ultra calendar feed', refresh_mode: 'PT4H', active: true },
  ]),
  WorkItems: sheet('WorkItems', HEADERS.WorkItems),
  WorkEvidence: sheet('WorkEvidence', HEADERS.WorkEvidence),
  ManualState: sheet('ManualState', HEADERS.ManualState),
  Reconciliation: sheet('Reconciliation', HEADERS.Reconciliation),
  LmsDataModel: sheet('LmsDataModel', HEADERS.LmsDataModel),
  _System: sheet('_System', ['key', 'value'], [{ key: 'school_lms_status', value: 'DESIGNED' }]),
};
const book = workbook(tables);

function item(key, title, due, extra = {}) {
  return {
    source_item_key: key,
    title,
    work_type: extra.work_type || 'ASSIGNMENT',
    requirement: extra.requirement || 'REQUIRED',
    due_mode: due ? 'DUE' : 'NONE',
    due_at: due,
    source_locator: extra.source_locator || 'page 2 / week 1',
    source_text: extra.source_text || `${title} due ${due || 'during term'}`,
  };
}

const initialItems = [
  item('week-01:ch1-smartbook', 'Chapter 1 SmartBook', '2026-09-07T03:59:00Z'),
  item('week-01:ch1-la-1', 'Chapter 1 LA #1 Perspectives in Psychology', '2026-09-07T03:59:00Z', { work_type: 'LAB' }),
  item('week-01:db-1', 'DB #1 Introductions', '2026-09-07T03:59:00Z', { work_type: 'DISCUSSION' }),
];
const course = { course_id: courseId, institution: 'Example Community College', course_code: 'PSY 1100', course_name: 'Introduction to Psychology', term: 'AU26', lms: 'Blackboard Ultra', timezone: 'America/New_York' };
const source = { source_id: pdfSource, source_type: 'COURSE_PLAN_PDF', source_name: 'PSY 1100 16-week Web Calendar AU26 Final Version.pdf', source_locator: 'local structured import', refresh_mode: 'ONCE' };

const imported = hooks.importCoursePlan(book, { course, source, items: initialItems });
assert.strictEqual(imported.created_work_count, 3);
assert.strictEqual(tables.WorkItems._values.length, 4);
assert.strictEqual(tables.WorkEvidence._values.length, 4);
assert.strictEqual(tables.LmsCourses._values[1][9], 'Preserve this note.');

const firstWorkId = tables.WorkItems._values[1][0];
const saved = hooks.setWorkStatus(book, { work_id: firstWorkId, status: 'DONE', manual_note_append: 'Student finished this item.' });
assert.strictEqual(saved.changed, true);
assert.strictEqual(tables.ManualState._values.length, 2);

const retry = hooks.importCoursePlan(book, { course, source, items: [
  item('week-01:ch1-smartbook', 'Chapter 1 SmartBook', '2026-09-08T03:59:00Z'),
  item('week-01:ch1-la-1', 'Chapter 1 LA #1 Perspectives in Psychology', '2026-09-07T03:59:00Z', { work_type: 'LAB' }),
] });
assert.strictEqual(tables.WorkItems._values[1][0], firstWorkId, 'source-key reimport must keep stable work_id');
assert.strictEqual(tables.WorkItems._values.length, 4, 'omitted source item must not delete canonical work');
assert.strictEqual(tables.ManualState._values[1][1], 'DONE', 'manual status must survive source refresh');
assert.match(tables.ManualState._values[1][6], /Student finished/);
assert.strictEqual(tables.WorkEvidence._values[3][10], false, 'omitted evidence is marked inactive, not deleted');

const icsResult = hooks.syncIcs(book, {
  course_id: courseId,
  source_id: icsSource,
  feed_fetched_at: '2026-09-01T15:00:00Z',
  ttl_seconds: 14400,
  events: [
    { uid: 'gradebook:week-01:ch1-smartbook', title: 'Chapter 1 SmartBook', due_at: '2026-09-08T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'UID gradebook', description: 'Read chapter 1.' },
    { uid: 'calendar:unlinked-1', title: 'Instructor office hour', due_at: '2026-09-02T20:00:00Z', uid_family: 'CALENDAR', source_anchor: 'UID calendar', description: 'Optional session.', course_hints: ['X-COURSE-CODE=PSY 1100'] },
  ],
});
assert.strictEqual(icsResult.linked_count, 1);
assert.strictEqual(icsResult.unlinked_count, 1);
assert.strictEqual(tables.WorkItems._values[1][0], firstWorkId);
assert.strictEqual(tables.WorkItems._values[1][6], '2026-09-08T03:59:00.000Z');
assert.ok(tables.Reconciliation._values.length > 1);

const secondIcs = hooks.syncIcs(book, {
  course_id: courseId,
  source_id: icsSource,
  feed_fetched_at: '2026-09-02T15:00:00Z',
  ttl_seconds: 14400,
  events: [{ uid: 'gradebook:week-01:ch1-smartbook', title: 'Chapter 1 SmartBook', due_at: '2026-09-08T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'UID gradebook', description: '' }],
});
assert.strictEqual(secondIcs.event_count, 1);
assert.strictEqual(tables.WorkItems._values[1][0], firstWorkId);
assert.ok(tables.WorkEvidence._values.some((row) => row[4] === 'calendar:unlinked-1' && row[10] === false));

const movedIcs = hooks.syncIcs(book, {
  course_id: courseId,
  source_id: icsSource,
  feed_fetched_at: '2026-09-03T15:00:00Z',
  ttl_seconds: 14400,
  events: [{ uid: 'gradebook:week-01:ch1-smartbook', title: 'Chapter 1 SmartBook', due_at: '2026-09-10T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'UID gradebook', description: 'Moved by instructor.' }],
});
assert.strictEqual(movedIcs.linked_count, 1);
assert.strictEqual(tables.WorkItems._values[1][0], firstWorkId, 'ICS due-date changes must keep work_id');
assert.strictEqual(tables.WorkItems._values[1][6], '2026-09-10T03:59:00.000Z');
assert.strictEqual(tables.ManualState._values[1][1], 'DONE', 'ICS refresh must preserve ManualState');
const issueCountBeforeRepeatDisappearance = tables.Reconciliation._values.length;
const disappearedIcs = hooks.syncIcs(book, {
  course_id: courseId,
  source_id: icsSource,
  feed_fetched_at: '2026-09-04T15:00:00Z',
  ttl_seconds: 14400,
  events: [],
});
assert.strictEqual(disappearedIcs.event_count, 0);
assert.strictEqual(tables.WorkItems._values[1][8], 'ACTIVE', 'the PDF evidence keeps the canonical work active when ICS disappears');
assert.strictEqual(tables.ManualState._values[1][1], 'DONE', 'source disappearance must preserve ManualState');
assert.ok(tables.Reconciliation._values.some((row) => row[5] === 'SOURCE_DISAPPEARED' && row[4] === 'gradebook:week-01:ch1-smartbook'));
hooks.syncIcs(book, {
  course_id: courseId,
  source_id: icsSource,
  feed_fetched_at: '2026-09-04T16:00:00Z',
  ttl_seconds: 14400,
  events: [],
});
assert.strictEqual(tables.Reconciliation._values.length, issueCountBeforeRepeatDisappearance + 1, 'repeated disappearance must not duplicate issues');
const returnedIcs = hooks.syncIcs(book, {
  course_id: courseId,
  source_id: icsSource,
  feed_fetched_at: '2026-09-05T15:00:00Z',
  ttl_seconds: 14400,
  events: [{ uid: 'gradebook:week-01:ch1-smartbook', title: 'Chapter 1 SmartBook', due_at: '2026-09-11T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'UID gradebook', description: 'Returned.' }],
});
assert.strictEqual(returnedIcs.reappeared_count, 1);
assert.strictEqual(tables.WorkItems._values[1][0], firstWorkId, 'reappeared ICS evidence must relink to the same work_id');
assert.strictEqual(tables.WorkItems._values[1][8], 'ACTIVE');
assert.strictEqual(tables.ManualState._values[1][1], 'DONE');

const status = hooks.readLmsStatus(book);
assert.strictEqual(status.courses[0].course_id, courseId);
assert.strictEqual(status.sources.some((entry) => entry.source_type === 'BLACKBOARD_ICS'), true);
assert.strictEqual(status.blackboard_ics.status, 'OK');
assert.strictEqual(status.blackboard_ics.ttl_seconds, 14400);

const integrity = hooks.checkIntegrity(book, courseId);
assert.ok(integrity.unresolved_reconciliation >= 1);
assert.ok(integrity.unlinked_ics_events.length === 0, 'disappeared unlinked event is inactive');
assert.ok(integrity.source_conflicts >= 1, 'PDF and ICS due-date claims remain inspectable as a conflict');
assert.ok(tables.Reconciliation._values.some((row) => row[5] === 'CONFLICTING_DUE_DATE'));
assert.strictEqual(integrity.blackboard_ics_status, 'OK');
assert.strictEqual(integrity.ok, false, 'integrity must fail closed while a source conflict/disappearance remains open');
assert.ok(integrity.canonical_work_count >= 3);

assert.strictEqual(hooks.normalizeLmsTitle('Chapter 1 LA #1 — Perspectives in Psychology'), 'chapter 1 la 1 perspectives in psychology');
const match = hooks.matchIcsWork([
  { course_id: courseId, work_id: 'work:a', title: 'Exam 1', due_at: '2026-10-11T03:59:00Z', canonical_status: 'ACTIVE' },
  { course_id: courseId, work_id: 'work:b', title: 'Exam 1', due_at: '2026-10-11T03:59:00Z', canonical_status: 'ACTIVE' },
], { course_id: courseId, title: 'Exam 1', due_at: '2026-10-11T03:59:00Z' });
assert.strictEqual(match.work, null);
assert.strictEqual(match.ambiguous, true);

const scopeCourseId = 'college:scope:au26';
const scopePdfSourceId = 'src:college:scope:au26:course-calendar-pdf';
const scopeIcsSourceId = 'src:college:scope:au26:blackboard-ics';
const scopeTables = {
  LmsCourses: sheet('LmsCourses', HEADERS.LmsCourses),
  CourseSources: sheet('CourseSources', HEADERS.CourseSources, [
    { source_id: scopeIcsSourceId, course_id: scopeCourseId, source_type: 'BLACKBOARD_ICS', source_name: 'Blackboard ICS', refresh_mode: 'PT4H', active: true },
  ]),
  WorkItems: sheet('WorkItems', HEADERS.WorkItems),
  WorkEvidence: sheet('WorkEvidence', HEADERS.WorkEvidence),
  ManualState: sheet('ManualState', HEADERS.ManualState),
  Reconciliation: sheet('Reconciliation', HEADERS.Reconciliation),
  LmsDataModel: sheet('LmsDataModel', HEADERS.LmsDataModel),
  ManualDone: sheet('ManualDone', ['item_key', 'done', 'marked_at', 'note', 'course_name', 'title'], [
    { item_key: 'legacy-scope-item', done: true, marked_at: '2026-08-01T12:00:00Z', note: 'legacy row', course_name: 'PSY 1100', title: 'Legacy item' },
  ]),
  _System: sheet('_System', ['key', 'value']),
};
const scopeBook = workbook(scopeTables);
const scopeCourse = { ...course, course_id: scopeCourseId, course_code: 'PSY 1100', course_name: 'Introduction to Psychology' };
const scopePdfSource = { ...source, source_id: scopePdfSourceId, source_locator: 'scope fixture' };
const scopeItems = [
  item('scope:smartbook', 'Chapter 1 SmartBook', '2026-09-07T03:59:00Z'),
  item('scope:lab', 'Chapter 1 LA #1 Perspectives in Psychology', '2026-09-07T03:59:00Z', { work_type: 'LAB' }),
  item('scope:db', 'DB #1 Introductions', '2026-09-07T03:59:00Z', { work_type: 'DISCUSSION' }),
  item('scope:approval', 'RM Approval Assignment', '2026-09-21T03:59:00Z'),
  item('scope:exam-1', 'Exam 1 Chapters 1-5', '2026-10-12T03:59:00Z', { work_type: 'EXAM' }),
  item('scope:mm-3', 'MM #3 Exam 1 Reflection', '2026-10-19T03:59:00Z', { work_type: 'REFLECTION' }),
  item('scope:extra-1', 'Optional Extra Credit #1', '2026-12-14T03:59:00Z', { requirement: 'OPTIONAL' }),
  item('scope:extra-2', 'Optional Extra Credit #2', '2026-12-14T03:59:00Z', { requirement: 'OPTIONAL' }),
  item('scope:final', 'Cumulative Final Exam Chapters 1-14', '2026-12-19T04:59:00Z', { work_type: 'EXAM' }),
  item('scope:ambiguous-a', 'Ambiguous Task', '2026-10-20T03:59:00Z'),
  item('scope:ambiguous-b', 'Ambiguous Task', '2026-10-20T03:59:00Z'),
];
hooks.importCoursePlan(scopeBook, { course: scopeCourse, source: scopePdfSource, items: scopeItems });
const scopeFirstWorkId = scopeTables.WorkItems._values[1][0];
hooks.setWorkStatus(scopeBook, { work_id: scopeFirstWorkId, status: 'DONE', manual_note_append: 'Keep this manual state.' });
const scopeWorkIdsBeforeSync = scopeTables.WorkItems._values.slice(1).map((row) => row[0]);
const scopeManualBeforeSync = clone(scopeTables.ManualState._values);
const scopeLegacyBeforeSync = clone(scopeTables.ManualDone._values);
const scopeBadEvent = {
  uid: 'scope:historical-bad',
  title: 'Old unrelated event',
  due_at: '2026-06-01T15:00:00Z',
  uid_family: 'GRADEBOOK',
  source_anchor: 'scope fixture',
  description: '',
  course_hints: ['X-COURSE-CODE=PSY 1100'],
};
const legacyUnlinkedEvent = {
  uid: 'scope:legacy-unlinked',
  title: 'Chapter 1 SmartBook',
  due_at: '2026-11-01T03:59:00Z',
  uid_family: 'GRADEBOOK',
  source_anchor: 'scope fixture',
  description: '',
  course_hints: ['X-COURSE-CODE=PSY 1100'],
};
const badScopeSync = hooks.syncIcs(scopeBook, {
  course_id: scopeCourseId,
  source_id: scopeIcsSourceId,
  feed_fetched_at: '2026-08-27T15:00:00Z',
  ttl_seconds: 14400,
  events: [scopeBadEvent, legacyUnlinkedEvent],
});
assert.strictEqual(badScopeSync.scoped_event_count, 2);
assert.strictEqual(badScopeSync.unlinked_count, 2);
assert.ok(scopeTables.WorkEvidence._values.some((row) => row[4] === scopeBadEvent.uid && row[10] === true));
assert.ok(scopeTables.WorkEvidence._values.some((row) => row[4] === legacyUnlinkedEvent.uid && row[1] === '' && row[10] === true));
const correctedScopeEvents = [
  { uid: scopeBadEvent.uid, title: scopeBadEvent.title, due_at: scopeBadEvent.due_at, uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:other-course', title: 'Chapter 1 SmartBook', due_at: '2026-09-07T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '', course_hints: ['X-COURSE-CODE=ENG 1100'] },
  { uid: legacyUnlinkedEvent.uid, title: legacyUnlinkedEvent.title, due_at: '2026-09-07T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:smartbook-ics', title: 'Ch 1 SmartBook', due_at: '2026-09-07T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:lab-ics', title: 'Ch 1 Lab Activity 1: Perspectives in Psychology', due_at: '2026-09-07T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:db-ics', title: 'Discussion Board #1', due_at: '2026-09-07T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:approval-ics', title: 'RM Approval Assignment (Only for students taking exams virtually)', due_at: '2026-09-21T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:exam-1-ics', title: 'Exam 1 (Official)', due_at: '2026-10-12T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:mm-3-ics', title: 'MM#3: Exam 1 Reflection', due_at: '2026-10-26T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:extra-1-ics', title: 'Optional Extra Credit Quiz #1', due_at: '2026-12-14T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:extra-2-ics', title: 'Optional Extra Credit Quiz #2', due_at: '2026-12-14T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:final-ics', title: 'Final Exam (Official)', due_at: '2026-12-19T04:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
  { uid: 'scope:ambiguous-ics', title: 'Ambiguous Task', due_at: '2026-10-20T03:59:00Z', uid_family: 'GRADEBOOK', source_anchor: 'scope fixture', description: '' },
];
const correctedScopeSync = hooks.syncIcs(scopeBook, {
  course_id: scopeCourseId,
  source_id: scopeIcsSourceId,
  feed_fetched_at: '2026-08-27T16:00:00Z',
  ttl_seconds: 14400,
  events: correctedScopeEvents,
});
assert.strictEqual(correctedScopeSync.event_count, correctedScopeEvents.length);
assert.strictEqual(correctedScopeSync.scoped_event_count, 11, 'only canonical PSY membership plus the ambiguous PSY candidate is in scope');
assert.strictEqual(correctedScopeSync.ignored_event_count, 2, 'other-course and historical events are ignored');
assert.strictEqual(correctedScopeSync.linked_count, 10);
assert.strictEqual(correctedScopeSync.unlinked_count, 1, 'the duplicate canonical candidate remains a reconciliation item');
assert.ok(correctedScopeSync.scope_reason_counts.EXPLICIT_OTHER_COURSE >= 1);
assert.ok(correctedScopeSync.scope_reason_counts.NO_CONSERVATIVE_COURSE_MATCH >= 1);
assert.ok(scopeTables.WorkEvidence._values.some((row) => row[4] === scopeBadEvent.uid && row[10] === false));
assert.ok(scopeTables.WorkEvidence._values.some((row) => row[4] === legacyUnlinkedEvent.uid && row[1] && row[10] === true), 'a previously unlinked event must relink to a canonical work');
assert.ok(scopeTables.Reconciliation._values.some((row) => row[4] === scopeBadEvent.uid && row[5] === 'UNLINKED_ICS_EVENT' && row[8] === 'RESOLVED'));
assert.ok(scopeTables.Reconciliation._values.some((row) => row[4] === legacyUnlinkedEvent.uid && row[2] === '' && row[5] === 'UNLINKED_ICS_EVENT' && row[8] === 'RESOLVED'), 'the legacy empty-work issue key must resolve after relinking');
assert.ok(!scopeTables.WorkEvidence._values.some((row) => row[4] === 'scope:other-course'));
assert.ok(!scopeTables.Reconciliation._values.some((row) => row[4] === 'scope:other-course'));
assert.deepStrictEqual(scopeTables.WorkItems._values.slice(1).map((row) => row[0]), scopeWorkIdsBeforeSync, 'ICS must not create or replace canonical work IDs');
assert.strictEqual(scopeTables.WorkItems._values[1][2], 'Chapter 1 SmartBook', 'mechanical ICS aliases must not rename canonical work');
assert.deepStrictEqual(scopeTables.ManualState._values, scopeManualBeforeSync, 'ICS must not change ManualState');
assert.deepStrictEqual(scopeTables.ManualDone._values, scopeLegacyBeforeSync, 'ICS must not change legacy ManualDone');
const scopeWorkIdsAfterSync = scopeTables.WorkItems._values.slice(1).map((row) => row[0]);
const scopeEvidenceBeforeRepeat = clone(scopeTables.WorkEvidence._values);
const scopeIssuesBeforeRepeat = clone(scopeTables.Reconciliation._values);
const repeatScopeSync = hooks.syncIcs(scopeBook, {
  course_id: scopeCourseId,
  source_id: scopeIcsSourceId,
  feed_fetched_at: '2026-08-27T16:00:00Z',
  ttl_seconds: 14400,
  events: clone(correctedScopeEvents),
});
assert.strictEqual(repeatScopeSync.changed, false, 'repeated corrected sync must be idempotent');
assert.deepStrictEqual(scopeTables.WorkEvidence._values, scopeEvidenceBeforeRepeat);
assert.deepStrictEqual(scopeTables.Reconciliation._values, scopeIssuesBeforeRepeat);
assert.deepStrictEqual(scopeTables.WorkItems._values.slice(1).map((row) => row[0]), scopeWorkIdsAfterSync);
assert.deepStrictEqual(scopeTables.ManualState._values, scopeManualBeforeSync);
assert.deepStrictEqual(scopeTables.ManualDone._values, scopeLegacyBeforeSync);
const mmScopeWorkRow = scopeTables.WorkItems._values.find((row) => row[2] === 'MM #3 Exam 1 Reflection');
const mmScopeWorkId = mmScopeWorkRow[0];
const mmEvidenceBeforeResolution = clone(scopeTables.WorkEvidence._values);
const mmResolution = hooks.resolveBlackboardDueConflict(scopeBook, {
  course_id: scopeCourseId,
  title: 'MM #3 Exam 1 Reflection',
  expected_pdf_due_at: '2026-10-19T03:59:00Z',
  expected_blackboard_due_at: '2026-10-26T03:59:00Z',
});
assert.strictEqual(mmResolution.work_id, mmScopeWorkId, 'reconciliation must preserve the stable work_id');
assert.strictEqual(mmResolution.canonical_due_at, '2026-10-26T03:59:00.000Z');
assert.strictEqual(mmScopeWorkRow[6], '2026-10-26T03:59:00.000Z');
assert.ok(mmResolution.preserved_evidence.some((entry) => entry.source_type === 'COURSE_PLAN_PDF' && entry.observed_due_at === '2026-10-19T03:59:00.000Z'));
assert.ok(mmResolution.preserved_evidence.some((entry) => entry.source_type === 'BLACKBOARD_ICS' && entry.observed_due_at === '2026-10-26T03:59:00.000Z'));
assert.deepStrictEqual(scopeTables.WorkEvidence._values, mmEvidenceBeforeResolution, 'due reconciliation must not rewrite evidence');
assert.deepStrictEqual(scopeTables.ManualState._values, scopeManualBeforeSync, 'due reconciliation must not change ManualState');
assert.deepStrictEqual(scopeTables.ManualDone._values, scopeLegacyBeforeSync, 'due reconciliation must not change legacy ManualDone');
assert.ok(scopeTables.Reconciliation._values.some((row) => row[2] === mmScopeWorkId && row[5] === 'CONFLICTING_DUE_DATE' && row[8] === 'RESOLVED' && /live Blackboard ICS/.test(row[7])));
const nearbyCollegeContext = hooks.buildCollegeContext(scopeBook, '2026-08-20', '2026-09-03');
assert.strictEqual(nearbyCollegeContext.work_items.length, 3, 'an empty ordinary window returns only the nearest three unfinished college items');
assert.ok(nearbyCollegeContext.work_items.every((entry) => entry.selection_mode === 'NEAREST_UPCOMING'));
assert.deepStrictEqual(
  Array.from(nearbyCollegeContext.work_items, (entry) => String(entry.title)).sort(),
  ['Chapter 1 LA #1 Perspectives in Psychology', 'DB #1 Introductions', 'RM Approval Assignment'].sort(),
  'DONE work is excluded from the nearest-upcoming fallback',
);
assert.ok(nearbyCollegeContext.work_items.every((entry) => entry.evidence.length === 1), 'ordinary non-conflicting items return one authoritative evidence record');
assert.strictEqual(nearbyCollegeContext.upcoming_fallbacks.length, 1);
assert.strictEqual(nearbyCollegeContext.upcoming_fallbacks[0].course_id, scopeCourseId);
assert.deepStrictEqual(scopeTables.WorkItems._values.slice(1).map((row) => row[0]), scopeWorkIdsAfterSync, 'context selection must preserve stable work IDs');
assert.deepStrictEqual(scopeTables.ManualState._values, scopeManualBeforeSync, 'context selection must not change ManualState');
assert.deepStrictEqual(scopeTables.ManualDone._values, scopeLegacyBeforeSync, 'context selection must not change legacy ManualDone');
const fullCollegeContext = hooks.buildCollegeContext(scopeBook, '2026-08-20', '2026-12-20');
assert.ok(nearbyCollegeContext.work_items.length < fullCollegeContext.work_items.length, 'ordinary context must not return the full semester');
assert.ok(JSON.stringify(nearbyCollegeContext).length < JSON.stringify(fullCollegeContext).length, 'ordinary context payload must remain compact');
const conflictCollegeContext = hooks.buildCollegeContext(scopeBook, '2026-10-26', '2026-10-26');
const conflictCollegeItem = conflictCollegeContext.work_items.find((entry) => entry.work_id === mmScopeWorkId);
assert.ok(conflictCollegeItem, 'the resolved reflection remains selectable by its canonical Blackboard due date');
assert.strictEqual(conflictCollegeItem.has_conflict, true, 'the historical source disagreement remains explicit');
assert.strictEqual(conflictCollegeItem.evidence.length, 2, 'conflicting items retain both PDF and ICS evidence');
assert.deepStrictEqual(Array.from(conflictCollegeItem.evidence, (entry) => String(entry.source_type)).sort(), ['BLACKBOARD_ICS', 'COURSE_PLAN_PDF']);
assert.strictEqual(hooks.normalizeIcsTitle('Ch 10 LA #2 — Review'), 'chapter 10 lab activity 2 review');
assert.strictEqual(hooks.normalizeLmsTitle('MM#3: Exam 1 Reflection'), 'mm 3 exam 1 reflection');
const farDueMatch = hooks.matchIcsWork([
  { course_id: scopeCourseId, work_id: 'work:far', title: 'Chapter 1 SmartBook', due_at: '2026-09-07T03:59:00Z', canonical_status: 'ACTIVE' },
], { course_id: scopeCourseId, title: 'Chapter 1 SmartBook', due_at: '2026-11-01T03:59:00Z' });
assert.strictEqual(farDueMatch.work, null, 'a far due date must not create a title-only match');
const ordinaryDriftMatch = hooks.matchIcsWork([
  { course_id: scopeCourseId, work_id: 'work:ordinary-drift', title: 'Chapter 1 SmartBook', due_at: '2026-09-07T03:59:00Z', canonical_status: 'ACTIVE' },
], { course_id: scopeCourseId, title: 'Chapter 1 SmartBook', due_at: '2026-09-14T03:59:00Z' });
assert.strictEqual(ordinaryDriftMatch.work, null, 'ordinary title matches require due-date agreement');
const mmConflictMatch = hooks.matchIcsWork([
  { course_id: scopeCourseId, work_id: 'work:mm-conflict', title: 'MM #3 Exam 1 Reflection', due_at: '2026-10-19T03:59:00Z', canonical_status: 'ACTIVE' },
], { course_id: scopeCourseId, title: 'MM#3: Exam 1 Reflection', due_at: '2026-10-26T03:59:00Z' });
assert.strictEqual(mmConflictMatch.work.work_id, 'work:mm-conflict', 'the observed MM exception must remain linkable for conflict reconciliation');
assert.strictEqual(hooks.scopeIcsEvent(scopeCourse, [{ course_id: scopeCourseId, work_id: 'work:far', title: 'Chapter 1 SmartBook', due_at: '2026-09-07T03:59:00Z', canonical_status: 'ACTIVE' }], { title: 'Chapter 1 SmartBook', due_at: '2026-11-01T03:59:00Z' }).in_scope, false);
const scopeIntegrity = hooks.checkIntegrity(scopeBook, scopeCourseId);
assert.strictEqual(scopeIntegrity.source_conflicts, 0, 'an explicitly resolved unchanged source disagreement is not an integrity failure');
assert.strictEqual(scopeIntegrity.resolved_source_conflicts, 1, 'the historical PDF/ICS disagreement remains auditable');
assert.strictEqual(scopeIntegrity.unlinked_ics_events.length, 1);
assert.strictEqual(scopeIntegrity.ok, false, 'unlinked ambiguous evidence still fails integrity closed');
const changedConflictEvents = clone(correctedScopeEvents);
changedConflictEvents.find((event) => event.uid === 'scope:mm-3-ics').due_at = '2026-10-27T03:59:00Z';
hooks.syncIcs(scopeBook, {
  course_id: scopeCourseId,
  source_id: scopeIcsSourceId,
  feed_fetched_at: '2026-08-28T16:00:00Z',
  ttl_seconds: 14400,
  events: changedConflictEvents,
});
const reopenedIntegrity = hooks.checkIntegrity(scopeBook, scopeCourseId);
assert.strictEqual(reopenedIntegrity.source_conflicts, 1, 'a changed source claim must reopen future conflict detection');
assert.strictEqual(reopenedIntegrity.resolved_source_conflicts, 0);
assert.ok(scopeTables.Reconciliation._values.some((row) => row[2] === mmScopeWorkId && row[5] === 'CONFLICTING_DUE_DATE' && row[8] === 'OPEN'));

const authSecret = 'test-shared-secret';
const authBody = JSON.stringify({
  course_id: courseId,
  source_id: icsSource,
  feed_fetched_at: '2026-09-01T15:00:00.000Z',
  ttl_seconds: 14400,
  events: Array.from({ length: 600 }, (_, index) => ({
    uid: `gradebook:week-${String((index % 16) + 1).padStart(2, '0')}:item-${index + 1}`,
    title: `Chapter ${index + 1} SmartBook — résumé and review`,
    due_at: `2026-09-${String((index % 28) + 1).padStart(2, '0')}T03:59:00.000Z`,
    uid_family: 'GRADEBOOK',
    source_anchor: `UID gradebook item ${index + 1}`,
    description: `Complete the assigned reading, review the examples, and submit the response. Деталь ${index}.`,
    location: '[location redacted]',
  })),
});
assert.ok(authBody.length > 100000, 'auth fixture must exercise a realistically large sync_ics body');
const authParameters = {
  op: 'sync_ics',
  from: '',
  to: '',
  ts: String(Math.floor(Date.now() / 1000)),
  nonce: 'auth-test-nonce-20260901',
};
const authCanonical = hooks.canonicalApiRequest('POST', 'sync_ics', authParameters, authBody);
const authSignature = hooks.hmacBase64(authCanonical, authSecret);
loaded.context.PropertiesService = {
  getScriptProperties: () => ({ getProperty: () => authSecret }),
};
const replayKeys = new Set();
loaded.context.CacheService = {
  getScriptCache: () => ({
    get: (key) => replayKeys.has(key) ? '1' : null,
    put: (key) => replayKeys.add(key),
  }),
};
assert.strictEqual(
  hooks.verifyApiRequest('POST', 'sync_ics', { ...authParameters, sig: authSignature }, authBody),
  true,
  'Apps Script must accept a Worker signature for a large UTF-8 sync_ics body',
);
assert.strictEqual(
  hooks.verifyApiRequest('POST', 'sync_ics', { ...authParameters, nonce: 'auth-test-tampered-20260901', sig: authSignature }, authBody.replace('résumé', 'resume')),
  false,
  'Apps Script must reject a tampered body',
);
assert.strictEqual(
  hooks.verifyApiRequest('POST', 'sync_ics', { ...authParameters, sig: authSignature }, authBody),
  false,
  'Apps Script replay protection must remain active',
);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const bulkCourseId = 'college:bulk:au26';
const bulkSourceId = 'src:college:bulk:au26:course-calendar-pdf';
const bulkTables = {
  LmsCourses: sheet('LmsCourses', HEADERS.LmsCourses),
  CourseSources: sheet('CourseSources', HEADERS.CourseSources),
  WorkItems: sheet('WorkItems', HEADERS.WorkItems),
  WorkEvidence: sheet('WorkEvidence', HEADERS.WorkEvidence),
  ManualState: sheet('ManualState', HEADERS.ManualState),
  Reconciliation: sheet('Reconciliation', HEADERS.Reconciliation),
  LmsDataModel: sheet('LmsDataModel', HEADERS.LmsDataModel),
  _System: sheet('_System', ['key', 'value']),
};
const bulkBook = workbook(bulkTables);
const bulkCourse = { ...course, course_id: bulkCourseId, course_code: 'PSY TEST' };
const bulkSource = { ...source, source_id: bulkSourceId, source_locator: 'pages 1-4' };
const bulkItems = Array.from({ length: 63 }, (_, index) => item(
  `week-${String(Math.floor(index / 4) + 1).padStart(2, '0')}:item-${index + 1}`,
  `Synthetic psychology item ${index + 1}`,
  `2026-09-${String((index % 28) + 1).padStart(2, '0')}T03:59:00Z`,
  { source_locator: `page ${(index % 4) + 1} / week ${Math.floor(index / 4) + 1}` },
));
const bulkImport = hooks.importCoursePlan(bulkBook, { course: bulkCourse, source: bulkSource, items: bulkItems });
assert.strictEqual(bulkImport.created_work_count, 63, 'a normal 50+ item plan must import in one operation');
assert.strictEqual(bulkTables.WorkItems._values.length, 64);
assert.strictEqual(bulkTables.WorkEvidence._values.length, 64);
assert.strictEqual(bulkTables.WorkEvidence._values[1][7], bulkItems[0].source_locator);
assert.strictEqual(bulkTables.WorkEvidence._values[1][8], bulkItems[0].source_text);
const bulkWorkIds = bulkTables.WorkItems._values.slice(1).map((row) => row[0]);
const bulkRetry = hooks.importCoursePlan(bulkBook, { course: bulkCourse, source: bulkSource, items: clone(bulkItems) });
assert.strictEqual(bulkRetry.created_work_count, 0, 'identical re-import must not create WorkItems');
assert.strictEqual(bulkTables.WorkItems._values.length, 64, 'identical re-import must not duplicate WorkItems');
assert.strictEqual(bulkTables.WorkEvidence._values.length, 64, 'identical re-import must not duplicate WorkEvidence');
assert.deepStrictEqual(bulkTables.WorkItems._values.slice(1).map((row) => row[0]), bulkWorkIds);
const modifiedBulkItems = clone(bulkItems);
modifiedBulkItems[0].due_at = '2026-10-01T03:59:00Z';
hooks.importCoursePlan(bulkBook, { course: bulkCourse, source: bulkSource, items: modifiedBulkItems });
assert.strictEqual(bulkTables.WorkItems._values[1][0], bulkWorkIds[0], 'modified due date must retain canonical identity');
assert.strictEqual(bulkTables.WorkItems._values[1][6], '2026-10-01T03:59:00.000Z');
assert.strictEqual(bulkTables.WorkEvidence._values[1][6], '2026-10-01T03:59:00.000Z');
const bulkBeforeInvalid = clone(bulkTables.WorkItems._values);
const invalidBulkItems = clone(modifiedBulkItems);
invalidBulkItems.push(item('invalid', 'Invalid item', 'not-a-date'));
assert.throws(() => hooks.importCoursePlan(bulkBook, { course: bulkCourse, source: bulkSource, items: invalidBulkItems }), /ISO date|invalid/);
assert.deepStrictEqual(bulkTables.WorkItems._values, bulkBeforeInvalid, 'invalid batch must fail before storage mutation');
assert.throws(() => hooks.importCoursePlan(bulkBook, { course: bulkCourse, source: { ...bulkSource, source_id: 'src:other:course-plan' }, items: modifiedBulkItems }), /belong to course_id/);
assert.deepStrictEqual(bulkTables.WorkItems._values, bulkBeforeInvalid, 'wrong source ID must not mutate the course');
assert.throws(() => hooks.importCoursePlan(bulkBook, { course: { ...bulkCourse, course_name: 'Wrong course' }, source: bulkSource, items: modifiedBulkItems }), /does not match/);
assert.deepStrictEqual(bulkTables.WorkItems._values, bulkBeforeInvalid, 'wrong course identity must not mutate the course');

const downstreamTables = {
  LmsCourses: sheet('LmsCourses', HEADERS.LmsCourses),
  CourseSources: sheet('CourseSources', HEADERS.CourseSources),
  WorkItems: sheet('WorkItems', HEADERS.WorkItems),
  WorkEvidence: sheet('WorkEvidence', HEADERS.WorkEvidence),
  ManualState: sheet('ManualState', HEADERS.ManualState),
  Reconciliation: sheet('Reconciliation', HEADERS.Reconciliation),
  LmsDataModel: sheet('LmsDataModel', HEADERS.LmsDataModel),
};
const downstreamBook = workbook(downstreamTables);
const downstreamState = {
  course: { ...course, active: true, created_at: '2026-08-29T05:00:00Z', updated_at: '2026-08-29T05:00:00Z' },
  source: {
    ...source, course_id: courseId, active: true, imported_at: '2026-08-29T05:00:00Z',
    logical_source_key: 'official-syllabus', source_version: '2026-08-15', source_revision: '1',
  },
  work_items: [{
    work_id: 'work:sqlite:quiz-1', course_id: courseId, title: 'Quiz 1', work_type: 'QUIZ',
    requirement: 'REQUIRED', due_mode: 'NONE', due_at: '', late_until: '',
    canonical_status: 'ACTIVE', primary_source_id: pdfSource,
    created_at: '2026-08-29T05:00:00Z', updated_at: '2026-08-29T05:00:00Z', notes: '',
    assessment_date: '2026-09-18', available_from: '', available_until: '',
  }],
  work_evidence: [{
    evidence_id: 'evidence:sqlite:quiz-1', work_id: 'work:sqlite:quiz-1', course_id: courseId,
    source_id: pdfSource, source_item_id: 'quiz-1', observed_title: 'Quiz 1', observed_due_at: '',
    source_anchor: 'page 5', source_text: 'In-class quiz', observed_at: '2026-08-29T05:00:00Z',
    active: true, observed_assessment_date: '2026-09-18', observed_available_from: '',
    observed_available_until: '',
  }],
  reconciliation: [],
};
hooks.applySqliteCoursePlanState(downstreamBook, downstreamState);
assert.strictEqual(downstreamTables.WorkItems._values.length, 2);
assert.strictEqual(downstreamTables.WorkItems._values[1][13], '2026-09-18', 'Google mirror preserves a date-only assessment without inventing time');
assert.strictEqual(downstreamTables.WorkEvidence._values[1][11], '2026-09-18');
assert.deepStrictEqual(
  downstreamTables.CourseSources._values[1].slice(11, 14),
  ['official-syllabus', '2026-08-15', '1'],
  'Google mirror preserves logical source identity and version metadata',
);
const exactDownstreamRows = clone(downstreamTables.WorkItems._values);
hooks.applySqliteCoursePlanState(downstreamBook, clone(downstreamState));
assert.deepStrictEqual(downstreamTables.WorkItems._values, exactDownstreamRows, 'exact downstream replay is differential and stable');

const phase6HeaderTables = {
  LmsCourses: sheet('LmsCourses', HEADERS.LmsCourses),
  CourseSources: sheet('CourseSources', HEADERS.CourseSources.slice(0, 11)),
  WorkItems: sheet('WorkItems', HEADERS.WorkItems.slice(0, 13)),
  WorkEvidence: sheet('WorkEvidence', HEADERS.WorkEvidence.slice(0, 11)),
  ManualState: sheet('ManualState', HEADERS.ManualState),
  Reconciliation: sheet('Reconciliation', HEADERS.Reconciliation),
  LmsDataModel: sheet('LmsDataModel', HEADERS.LmsDataModel),
};
hooks.ensureLmsWorkbook(workbook(phase6HeaderTables));
assert.deepStrictEqual(phase6HeaderTables.WorkItems._values[0], HEADERS.WorkItems, 'schema upgrade appends assessment columns to the certified Phase 6 WorkItems header');
assert.deepStrictEqual(phase6HeaderTables.WorkEvidence._values[0], HEADERS.WorkEvidence, 'schema upgrade appends assessment columns to the certified Phase 6 WorkEvidence header');
assert.deepStrictEqual(phase6HeaderTables.CourseSources._values[0], HEADERS.CourseSources, 'schema upgrade appends source metadata columns to the certified Phase 6 CourseSources header');

console.log('SCC Lite LMS storage tests: PASS');
