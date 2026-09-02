/**
 * SCC Lite — HOME-account Apps Script.
 *
 * This project owns source discovery and HomeSourceCache. Schoology is
 * read-only. Apps Script keeps teacher evidence raw; ChatGPT interprets it.
 *
 * Required Script Properties:
 *   SCHOOLOGY_CONSUMER_KEY
 *   SCHOOLOGY_CONSUMER_SECRET
 *   SCC_MCP_SHARED_SECRET
 *   SCC_QUICK_CAPTURE_URL
 *   SCC_QUICK_CAPTURE_SECRET
 *   SCC_QUICK_CAPTURE_ACCESS_KEY
 */

var SCC_LITE = Object.freeze({
  SPREADSHEET_ID: '1tVBfoxVF-E8_EyyHeJdhFIbkjHeZ7AE8W0DA4seLS9Q',
  TIMEZONE: 'America/New_York',
  API_BASE: 'https://api.schoology.com/v1',
  PAGE_SIZE: 100,
  LOCK_WAIT_MS: 5000,
  MAX_RUNTIME_MS: 315000,
  COMMIT_RESERVE_MS: 45000,
  MATERIAL_LIMIT: 1500,
  MAX_CONTENT_CHARS: 49000,
  MAX_CONTEXT_ROWS: 2500,
  MAX_MANUAL_ROWS: 500,
  MAX_MANUAL_NOTE_CHARS: 1000,
  MAX_WINDOW_DAYS: 62,
  LMS_MAX_WINDOW_DAYS: 370,
  LMS_MAX_ITEMS: 2500,
  LMS_MAX_EVIDENCE: 6000,
  LMS_MAX_ISSUES: 6000,
  LMS_ICS_MAX_CONFLICT_DRIFT_DAYS: 14,
  HEALTH_ROW_MARKER: '__SCC_SOURCE_HEALTH_V1__',
  SOURCE_SCORE_MINIMUM: 42,
  SOURCE_SWITCH_MARGIN: 18,
  ACTIVE_SHEETS: [
    'Courses', 'SourceTargets', 'ManualDone', 'HomeSourceCache',
    'SchoolSourceCache', '_System'
  ],
  HEADERS: {
    Courses: [
      'enabled', 'course_name', 'section_id', 'course_id', 'section_title',
      'notes'
    ],
    SourceTargets: [
      'enabled', 'section_id', 'course_name', 'owner', 'source_type',
      'source_title', 'source_url'
    ],
    ManualDone: ['item_key', 'done', 'marked_at', 'note', 'course_name', 'title'],
    HomeSourceCache: [
      'section_id', 'course_name', 'date', 'source_title', 'source_url',
      'text', 'last_success_at', 'ManualNote'
    ],
    SchoolSourceCache: [
      'section_id', 'course_name', 'date', 'source_title', 'source_url',
      'text', 'last_success_at', 'ManualNote'
    ],
    LmsCourses: [
      'course_id', 'institution', 'course_code', 'course_name', 'term', 'lms',
      'lms_course_id', 'timezone', 'active', 'notes', 'created_at', 'updated_at'
    ],
    CourseSources: [
      'source_id', 'course_id', 'source_type', 'source_name', 'source_url',
      'source_locator', 'refresh_mode', 'imported_at', 'last_checked_at',
      'active', 'notes', 'logical_source_key', 'source_version',
      'source_revision'
    ],
    WorkItems: [
      'work_id', 'course_id', 'title', 'work_type', 'requirement', 'due_mode',
      'due_at', 'late_until', 'canonical_status', 'primary_source_id',
      'created_at', 'updated_at', 'notes', 'assessment_date', 'available_from',
      'available_until'
    ],
    WorkEvidence: [
      'evidence_id', 'work_id', 'course_id', 'source_id', 'source_item_id',
      'observed_title', 'observed_due_at', 'source_anchor', 'source_text',
      'observed_at', 'active', 'observed_assessment_date',
      'observed_available_from', 'observed_available_until'
    ],
    ManualState: [
      'work_id', 'status', 'status_set_at', 'due_override_at',
      'requirement_override', 'title_override', 'manual_note', 'updated_at',
      'updated_by'
    ],
    Reconciliation: [
      'issue_id', 'course_id', 'work_id', 'source_id', 'source_item_id',
      'issue_type', 'severity', 'details', 'status', 'created_at', 'resolved_at'
    ],
    LmsDataModel: ['area', 'rule', 'notes']
  },
  DEFAULT_COURSES: [
    [true, 'AP Physics 1', '1000000001', '2000000001', 'Room A Period 1', ''],
    [true, 'AP Computer Science A', '1000000002', '2000000002', 'Period 2', ''],
    [true, 'AP Calculus BC', '1000000003', '2000000003', 'Room B Period 3', ''],
    [true, 'AP Statistics', '1000000004', '2000000004', 'Room C Period 4', ''],
    [true, 'AP Biology', '1000000005', '2000000005', 'Room D Period 5', '']
  ]
});


/** Creates the compatibility schema and retires legacy routine HOME triggers. */
function setupSccLite() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCC_LITE.LOCK_WAIT_MS)) {
    throw new Error('SCC Lite setup is already running.');
  }
  try {
    var spreadsheet = sccOpenSpreadsheet_();
    spreadsheet.setSpreadsheetTimeZone(SCC_LITE.TIMEZONE);
    sccEnsureWorkbook_(spreadsheet, true);
    sccEnsureLmsWorkbook_(spreadsheet);
    sccEnsureSystemDefaults_(spreadsheet);
    sccRetireLegacyHomeTriggers_();
  } finally {
    lock.releaseLock();
  }
}


/**
 * Phase 8A tombstone for any trigger left behind by an older deployment.
 */
function refreshSccLite() {
  throw new Error('Legacy HOME synchronization is retired. Use the Worker collector scheduler.');
}


/**
 * COLD / OPERATOR-ONLY / NON-ROUTINE HOME recovery. A course is committed only after discovery,
 * source reading, and dated-unit extraction have all succeeded. Existing
 * cache rows are never changed before a complete replacement is validated.
 */
function sccRunLegacyHomeRecovery_() {
  var startedAtMs = Date.now();
  var attemptAt = new Date();
  var spreadsheet = sccOpenSpreadsheet_();
  sccEnsureWorkbook_(spreadsheet, false);

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCC_LITE.LOCK_WAIT_MS)) {
    sccSetSystemValues_(spreadsheet, {
      source_discovery_status: 'SKIPPED_BUSY',
      source_discovery_last_error: 'Another SCC Lite refresh is running.'
    });
    return;
  }

  try {
    sccSetSystemValues_(spreadsheet, {
      source_discovery_last_attempt: sccIso_(attemptAt),
      source_discovery_status: 'RUNNING',
      source_discovery_last_error: '',
      home_cache_last_attempt: sccIso_(attemptAt),
      home_cache_status: 'RUNNING',
      home_cache_last_error: ''
    });

    var auth = sccReadSchoologyAuth_();
    if (!auth) {
      var notConfigured = {
        source_discovery_last_attempt: sccIso_(attemptAt),
        source_discovery_status: 'NOT_CONFIGURED',
        source_discovery_last_error: 'Missing Schoology Script Properties.',
        home_cache_last_attempt: sccIso_(attemptAt),
        home_cache_status: 'NOT_CONFIGURED',
        home_cache_last_error: 'Missing Schoology Script Properties.'
      };
      sccSetSystemValues_(spreadsheet, notConfigured);
      sccPersistHomeHealthState_(spreadsheet, notConfigured);
      return;
    }

    var courses = sccReadEnabledCourses_(spreadsheet);
    if (!courses.length) {
      var noCourses = {
        source_discovery_last_attempt: sccIso_(attemptAt),
        source_discovery_status: 'ERROR',
        source_discovery_last_error: 'No enabled Courses rows were found.',
        home_cache_last_attempt: sccIso_(attemptAt),
        home_cache_status: 'ERROR',
        home_cache_last_error: 'No enabled Courses rows were found.'
      };
      sccSetSystemValues_(spreadsheet, noCourses);
      sccPersistHomeHealthState_(spreadsheet, noCourses);
      return;
    }

    sccEnsureSourceTargetRows_(spreadsheet, courses);
    var targetsBySection = sccRowsByKey_(
      sccReadObjects_(spreadsheet, 'SourceTargets', SCC_LITE.HEADERS.SourceTargets),
      'section_id'
    );
    var client = new SccSchoologyClient_(auth.consumerKey, auth.consumerSecret);
    var now = new Date();
    var discoverySuccesses = 0;
    var homeCacheSuccesses = 0;
    var schoolTargets = 0;
    var errors = [];
    var warnings = [];

    courses.forEach(function(course) {
      if (!sccHasRuntime_(startedAtMs, SCC_LITE.COMMIT_RESERVE_MS)) {
        errors.push(course.course_name + ': runtime cutoff');
        return;
      }
      var previous = targetsBySection[String(course.section_id)] || null;
      if (previous && !sccTruthy_(previous.enabled)) {
        warnings.push(course.course_name + ': SourceTarget is disabled; skipped.');
        return;
      }
      try {
        var result = sccRefreshCourse_(
          spreadsheet, client, course, previous, now, startedAtMs
        );
        discoverySuccesses += result.discoveryOk ? 1 : 0;
        homeCacheSuccesses += result.cacheUpdated ? 1 : 0;
        schoolTargets += result.owner === 'SCHOOL' ? 1 : 0;
        if (result.warning) warnings.push(course.course_name + ': ' + result.warning);
      } catch (error) {
        errors.push(course.course_name + ': ' + sccSanitizeError_(error));
      }
    });

    var discoveryStatus = errors.length ?
      (discoverySuccesses ? 'PARTIAL' : 'ERROR') : 'OK';
    var cacheStatus = errors.length ? (homeCacheSuccesses ? 'PARTIAL' : 'ERROR') :
      (homeCacheSuccesses ? 'OK' : 'NO_HOME_SOURCES');
    var errorText = errors.concat(warnings).slice(0, 8).join(' | ').slice(0, 700);
    var updates = {
      source_discovery_last_attempt: sccIso_(attemptAt),
      source_discovery_status: discoveryStatus,
      source_discovery_last_error: errorText,
      home_cache_last_attempt: sccIso_(attemptAt),
      home_cache_status: cacheStatus,
      home_cache_last_error: errorText,
      home_cache_source_count: homeCacheSuccesses,
      school_owned_source_count: schoolTargets
    };
    if (discoverySuccesses > 0) {
      updates.source_discovery_last_success = sccIso_(new Date());
    }
    if (homeCacheSuccesses > 0) {
      updates.home_cache_last_success = sccIso_(new Date());
    }
    sccSetSystemValues_(spreadsheet, updates);
    sccPersistHomeHealthState_(spreadsheet, updates);
  } catch (error) {
    var failed = {
      source_discovery_last_attempt: sccIso_(attemptAt),
      source_discovery_status: 'ERROR',
      source_discovery_last_error: sccSanitizeError_(error),
      home_cache_last_attempt: sccIso_(attemptAt),
      home_cache_status: 'ERROR',
      home_cache_last_error: sccSanitizeError_(error)
    };
    sccSetSystemValues_(spreadsheet, failed);
    try { sccPersistHomeHealthState_(spreadsheet, failed); } catch (ignored) {}
  } finally {
    lock.releaseLock();
  }
}


/** Authenticated read/write API used by the production MCP Worker. */
function doGet(e) {
  var parameters = e && e.parameter ? e.parameter : {};
  if (!String(parameters.op || '').trim()) {
    return HtmlService.createHtmlOutputFromFile('QuickCapture')
      .setTitle('SCC Quick Capture')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  return sccHandlePrivateApi_('GET', e, '');
}


function doPost(e) {
  var body = e && e.postData && e.postData.contents ? e.postData.contents : '';
  return sccHandlePrivateApi_('POST', e, body);
}


/** Browser-callable, narrowly scoped proxy for the Chromebook capture page. */
function submitQuickCapture(rawText, mutationId, accessKey) {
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
  if (!expectedAccessKey || !sccConstantTimeEqual_(String(accessKey || ''), expectedAccessKey)) {
    throw new Error('The capture access key is incorrect.');
  }
  var url = String(properties.getProperty('SCC_QUICK_CAPTURE_URL') || '').trim();
  var secret = String(properties.getProperty('SCC_QUICK_CAPTURE_SECRET') || '');
  if (!/^https:\/\//.test(url) || !/\/inbox\/capture\/?$/.test(url) || !secret) {
    throw new Error('Quick Capture is not configured.');
  }

  var response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json; charset=utf-8',
    headers: {Authorization: 'Bearer ' + secret},
    payload: JSON.stringify({
      raw_text: rawText,
      source: 'chromebook-apps-script',
      mutation_id: mutationId
    }),
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  var parsed;
  try {
    parsed = JSON.parse(response.getContentText());
  } catch (ignored) {
    throw new Error('The capture service returned an invalid response. Please retry.');
  }
  if (code < 200 || code >= 300 || !parsed || parsed.ok !== true || !parsed.entry) {
    throw new Error('The capture was not accepted. Please retry.');
  }
  return {
    ok: true,
    id: String(parsed.entry.id || ''),
    created_at: String(parsed.entry.created_at || ''),
    replay: parsed.replay === true
  };
}


function sccHandlePrivateApi_(method, event, body) {
  try {
    var operationStartedAtMs = Date.now();
    var parameters = event && event.parameter ? event.parameter : {};
    var operation = String(parameters.op || '').trim();
    if (!sccVerifyApiRequest_(method, operation, parameters, body)) {
      return sccJsonResponse_({ok: false, error: 'Unauthorized.'});
    }

    // Phase 8B retains only the downstream compatibility adapter. Canonical recovery
    // uses Durable Object SQLite PITR plus independently verified logical exports.
    if (operation !== 'sqlite_manual_apply') {
      return sccJsonResponse_({
        ok: false,
        code: 'LEGACY_OPERATION_RETIRED',
        error: 'Google operational authority is retired.'
      });
    }

    var spreadsheetOpenStartedAtMs = Date.now();
    var spreadsheet = sccOpenSpreadsheet_();
    var spreadsheetOpenMs = Date.now() - spreadsheetOpenStartedAtMs;
    if (operation === 'context') {
      var requestedContextFrom = String(parameters.from || '');
      var requestedContextTo = String(parameters.to || '');
      var legacyContextFrom = requestedContextFrom;
      var legacyContextTo = requestedContextTo;
      if (sccIsDateKey_(requestedContextFrom) && sccIsDateKey_(requestedContextTo) &&
          sccDaySpan_(requestedContextFrom, requestedContextTo) > SCC_LITE.MAX_WINDOW_DAYS) {
        var compatibilityToday = sccTodayKey_();
        legacyContextFrom = sccAddDaysKey_(compatibilityToday, -7);
        legacyContextTo = sccAddDaysKey_(compatibilityToday, 7);
      }
      var legacyContextStartedAtMs = Date.now();
      var context = sccBuildContext_(
        spreadsheet, legacyContextFrom, legacyContextTo
      );
      var legacyContextMs = Date.now() - legacyContextStartedAtMs;
      if (requestedContextFrom && requestedContextTo) context.target.requested_range = {from: requestedContextFrom, to: requestedContextTo};
      var collegeContextStartedAtMs = Date.now();
      context.college = sccBuildCollegeContext_(
        spreadsheet, requestedContextFrom, requestedContextTo
      );
      context.timing_ms.spreadsheet_open = spreadsheetOpenMs;
      context.timing_ms.legacy_context_total = legacyContextMs;
      context.timing_ms.college_context_total = Date.now() - collegeContextStartedAtMs;
      context.timing_ms.backend_total = Date.now() - operationStartedAtMs;
      return sccJsonResponse_({ok: true, context: context});
    }
    if (operation === 'lms_status') {
      return sccJsonResponse_({ok: true, result: sccReadLmsStatus_(spreadsheet)});
    }
    if (operation === 'integrity') {
      return sccJsonResponse_({ok: true, result: sccCheckIntegrity_(spreadsheet, String(parameters.course_id || parameters.from || ''))});
    }
    if (operation === 'courses') {
      var coursesReadStartedAtMs = Date.now();
      var courses = sccReadEnabledCourses_(spreadsheet).map(function(course) {
        return {
          course_name: course.course_name,
          section_id: course.section_id,
          course_id: course.course_id
        };
      });
      return sccJsonResponse_({
        ok: true,
        courses: courses,
        timing_ms: {
          courses_read: Date.now() - coursesReadStartedAtMs,
          backend_total: Date.now() - operationStartedAtMs
        }
      });
    }
    if (operation === 'sqlite_manual_apply') {
      if (method !== 'POST') return sccJsonResponse_({ok: false, error: 'POST required.'});
      var sqliteManualLock = LockService.getScriptLock();
      if (!sqliteManualLock.tryLock(SCC_LITE.LOCK_WAIT_MS)) {
        return sccJsonResponse_({ok: false, error: 'SQLite manual mirror is busy.'});
      }
      try {
        var sqliteManualResult = sccApplySqliteManualState_(
          spreadsheet, sccParseApiBody_(body)
        );
        return sccJsonResponse_({
          ok: true,
          status: sqliteManualResult.status,
          generation: sqliteManualResult.generation,
          entity_key: sqliteManualResult.entity_key
        });
      } finally {
        sqliteManualLock.releaseLock();
      }
    }
    if (operation === 'mark_done' || operation === 'unmark_done') {
      if (method !== 'POST') return sccJsonResponse_({ok: false, error: 'POST required.'});
      var request = sccParseApiBody_(body);
      request.done = operation === 'mark_done';
      var result = sccUpsertManualDone_(spreadsheet, request);
      result.timing_ms.spreadsheet_open = spreadsheetOpenMs;
      result.timing_ms.backend_total = Date.now() - operationStartedAtMs;
      return sccMutationResponse_(spreadsheet, result, parameters.to);
    }
    if (operation === 'set_manual_note') {
      if (method !== 'POST') return sccJsonResponse_({ok: false, error: 'POST required.'});
      var noteResult = sccSetManualNote_(spreadsheet, sccParseApiBody_(body));
      noteResult.timing_ms.spreadsheet_open = spreadsheetOpenMs;
      noteResult.timing_ms.backend_total = Date.now() - operationStartedAtMs;
      return sccMutationResponse_(spreadsheet, noteResult, parameters.to);
    }
    if (operation === 'import_course_plan' || operation === 'set_work_status' || operation === 'resolve_blackboard_due_conflict' || operation === 'sync_ics' || operation === 'record_ics_health') {
      if (method !== 'POST') return sccJsonResponse_({ok: false, error: 'POST required.'});
      var lmsLock = LockService.getScriptLock();
      if (!lmsLock.tryLock(SCC_LITE.LOCK_WAIT_MS)) return sccJsonResponse_({ok: false, error: 'LMS mutation is busy.'});
      try {
        sccEnsureLmsWorkbook_(spreadsheet);
        var lmsRequest = sccParseApiBody_(body);
        var lmsResult;
        if (operation === 'import_course_plan') lmsResult = sccImportCoursePlan_(spreadsheet, lmsRequest);
        else if (operation === 'set_work_status') lmsResult = sccSetWorkStatus_(spreadsheet, lmsRequest);
        else if (operation === 'resolve_blackboard_due_conflict') lmsResult = sccLmsResolveBlackboardDueConflict_(spreadsheet, lmsRequest);
        else if (operation === 'sync_ics') lmsResult = sccSyncIcs_(spreadsheet, lmsRequest);
        else lmsResult = sccRecordIcsHealth_(spreadsheet, lmsRequest);
        lmsResult.timing_ms = lmsResult.timing_ms || {};
        lmsResult.timing_ms.spreadsheet_open = spreadsheetOpenMs;
        lmsResult.timing_ms.backend_total = Date.now() - operationStartedAtMs;
        return sccMutationResponse_(spreadsheet, lmsResult, parameters.to);
      } finally {
        lmsLock.releaseLock();
      }
    }
    return sccJsonResponse_({ok: false, error: 'Unknown operation.'});
  } catch (error) {
    return sccJsonResponse_({ok: false, error: sccSanitizeError_(error)});
  }
}


function sccSqliteManualPropertyKey_(entityKey) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, entityKey, Utilities.Charset.UTF_8
  );
  return 'SCC_SQLITE_ENTITY_GEN_' + bytes.map(function(value) {
    return ('0' + ((value + 256) % 256).toString(16)).slice(-2);
  }).join('');
}


function sccApplySqliteManualState_(spreadsheet, request) {
  var generation = Number(request.generation);
  var entityKey = String(request.entity_key || '').trim();
  var domain = String(request.domain || '').trim();
  var state = request.state;
  if (!Number.isInteger(generation) || generation < 1) {
    throw new Error('SQLite manual generation is invalid.');
  }
  if (!entityKey || entityKey.length > 500 || !state || typeof state !== 'object') {
    throw new Error('SQLite manual state payload is invalid.');
  }
  var properties = PropertiesService.getScriptProperties();
  var propertyKey = sccSqliteManualPropertyKey_(entityKey);
  var priorGeneration = Number(properties.getProperty(propertyKey) || 0);
  if (generation <= priorGeneration) {
    return {status: 'STALE_REJECTED', generation: priorGeneration, entity_key: entityKey};
  }

  if (domain === 'legacy_manual_done') {
    sccApplySqliteManualDoneState_(spreadsheet, state);
  } else if (domain === 'manual_notes') {
    sccApplySqliteManualNoteState_(spreadsheet, state);
  } else if (domain === 'manual_state') {
    sccApplySqliteWorkStatusState_(spreadsheet, state);
  } else if (domain === 'reconciliation') {
    sccApplySqliteReconciliationState_(spreadsheet, state);
  } else if (domain === 'course_plan') {
    sccApplySqliteCoursePlanState_(spreadsheet, state);
  } else {
    throw new Error('Unsupported SQLite manual state domain.');
  }

  properties.setProperty(propertyKey, String(generation));
  var priorGlobal = Number(properties.getProperty('SCC_SQLITE_MANUAL_MAX_GENERATION') || 0);
  if (generation > priorGlobal) {
    properties.setProperty('SCC_SQLITE_MANUAL_MAX_GENERATION', String(generation));
  }
  return {status: 'APPLIED', generation: generation, entity_key: entityKey};
}


function sccApplySqliteCoursePlanState_(spreadsheet, state) {
  if (!state.course || !state.source || !Array.isArray(state.work_items) ||
      !Array.isArray(state.work_evidence) || !Array.isArray(state.reconciliation)) {
    throw new Error('SQLite course-plan state payload is invalid.');
  }
  sccEnsureLmsWorkbook_(spreadsheet);
  var courseId = sccLmsText_(state.course.course_id, 'course_id', 180, true);
  var sourceId = sccLmsText_(state.source.source_id, 'source_id', 240, true);
  if (String(state.source.course_id || '') !== courseId ||
      String(state.source.source_type || '').toUpperCase() !== 'COURSE_PLAN_PDF') {
    throw new Error('SQLite course-plan source identity is invalid.');
  }
  var specifications = [
    {name: 'LmsCourses', id: 'course_id', rows: [state.course]},
    {name: 'CourseSources', id: 'source_id', rows: [state.source]},
    {name: 'WorkItems', id: 'work_id', rows: state.work_items},
    {name: 'WorkEvidence', id: 'evidence_id', rows: state.work_evidence},
    {name: 'Reconciliation', id: 'issue_id', rows: state.reconciliation}
  ];
  specifications.forEach(function(specification) {
    var table = sccLmsTable_(spreadsheet, specification.name);
    specification.rows.forEach(function(row) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error('SQLite course-plan row is invalid.');
      }
      if (specification.name === 'WorkItems' && String(row.course_id || '') !== courseId) {
        throw new Error('SQLite course-plan WorkItem course mismatch.');
      }
      if (specification.name === 'WorkEvidence' &&
          (String(row.course_id || '') !== courseId || String(row.source_id || '') !== sourceId)) {
        throw new Error('SQLite course-plan evidence identity mismatch.');
      }
      sccLmsApplyExactRow_(table, specification.id, row);
    });
  });
}


function sccLmsApplyExactRow_(table, idField, row) {
  var id = sccLmsText_(row[idField], idField, 240, true);
  var existing = sccLmsFindRow_(sccLmsRowsById_(table, idField), id);
  var normalized = {};
  table.header.forEach(function(field) {
    normalized[field] = row[field] === null || row[field] === undefined ? '' : row[field];
  });
  if (existing) {
    if (JSON.stringify(sccObjectToRow_(existing.data, table.header)) ===
        JSON.stringify(sccObjectToRow_(normalized, table.header))) return false;
    sccLmsSetRow_(table, existing.rowNumber, normalized);
    existing.data = normalized;
    return true;
  }
  sccLmsAppendRow_(table, normalized);
  return true;
}


function sccApplySqliteManualDoneState_(spreadsheet, state) {
  var itemKey = sccLmsText_(state.item_key, 'item_key', 240, true);
  var sheet = spreadsheet.getSheetByName('ManualDone');
  if (!sheet) throw new Error('Missing required sheet: ManualDone.');
  sccAssertHeader_(sheet, SCC_LITE.HEADERS.ManualDone);
  var targetRow = 0;
  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    sheet.getRange(2, 1, lastRow - 1, 1).getValues().forEach(function(row, index) {
      if (String(row[0] || '').trim() === itemKey) targetRow = index + 2;
    });
  }
  var replacement = {
    item_key: itemKey,
    done: Boolean(state.done),
    marked_at: String(state.marked_at || ''),
    note: sccLmsText_(state.note, 'note', 1000, false),
    course_name: sccLmsText_(state.course_name, 'course_name', 240, false),
    title: sccLmsText_(state.title, 'title', 500, false)
  };
  var rowValues = sccObjectToRow_(replacement, SCC_LITE.HEADERS.ManualDone)
    .map(sccSheetInputValue_);
  if (targetRow) sheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
  else sheet.getRange(Math.max(2, lastRow + 1), 1, 1, rowValues.length).setValues([rowValues]);
}


function sccApplySqliteManualNoteState_(spreadsheet, state) {
  var identity = sccParseSourceRef_(state.source_ref);
  var note = String(state.note || '');
  if (!note || note.length > SCC_LITE.MAX_MANUAL_NOTE_CHARS) {
    throw new Error('SQLite ManualNote state is invalid.');
  }
  var sheetName = identity.owner === 'HOME' ? 'HomeSourceCache' : 'SchoolSourceCache';
  var header = SCC_LITE.HEADERS[sheetName];
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw new Error('Missing required sheet: ' + sheetName + '.');
  sccAssertHeader_(sheet, header);
  var matches = [];
  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    sheet.getRange(2, 1, lastRow - 1, 3).getValues().forEach(function(row, index) {
      if (String(row[0] || '').trim() === identity.section_id &&
          sccDateKeyFromValue_(row[2]) === identity.date) matches.push(index + 2);
    });
  }
  if (matches.length !== 1) throw new Error('SQLite ManualNote source_ref is not unique.');
  sheet.getRange(matches[0], header.indexOf('ManualNote') + 1, 1, 1)
    .setValue(sccSheetInputValue_(note));
}


function sccApplySqliteWorkStatusState_(spreadsheet, state) {
  sccEnsureLmsWorkbook_(spreadsheet);
  var table = sccLmsTable_(spreadsheet, 'ManualState');
  var workId = sccLmsText_(state.work_id, 'work_id', 240, true);
  var existing = sccLmsFindRow_(sccLmsRowsById_(table, 'work_id'), workId);
  var next = {
    work_id: workId,
    status: sccLmsRequiredEnum_(state.status, 'status', ['DONE', 'NOT_DONE']),
    status_set_at: String(state.status_set_at || ''),
    due_override_at: String(state.due_override_at || ''),
    requirement_override: String(state.requirement_override || ''),
    title_override: String(state.title_override || ''),
    manual_note: String(state.manual_note || ''),
    updated_at: String(state.updated_at || ''),
    updated_by: sccLmsText_(state.updated_by || 'chatgpt', 'updated_by', 120, false)
  };
  if (existing) sccLmsSetRow_(table, existing.rowNumber, next);
  else sccLmsAppendRow_(table, next);
}


function sccApplySqliteReconciliationState_(spreadsheet, state) {
  sccEnsureLmsWorkbook_(spreadsheet);
  if (!state.work || !state.issue) throw new Error('SQLite reconciliation state is invalid.');
  var workTable = sccLmsTable_(spreadsheet, 'WorkItems');
  var issueTable = sccLmsTable_(spreadsheet, 'Reconciliation');
  var workId = sccLmsText_(state.work.work_id, 'work_id', 240, true);
  var issueId = sccLmsText_(state.issue.issue_id, 'issue_id', 240, true);
  var workRow = sccLmsFindRow_(sccLmsRowsById_(workTable, 'work_id'), workId);
  var issueRow = sccLmsFindRow_(sccLmsRowsById_(issueTable, 'issue_id'), issueId);
  if (!workRow || !issueRow) throw new Error('SQLite reconciliation target is missing.');
  sccLmsSetRow_(workTable, workRow.rowNumber, state.work);
  sccLmsSetRow_(issueTable, issueRow.rowNumber, state.issue);
}


/** A mirror snapshot failure never changes a confirmed authoritative Google result. */
function sccMutationResponse_(spreadsheet, result, deliveryMode) {
  if (String(deliveryMode || '') === 'deferred_sqlite_mirror') {
    return sccJsonResponse_({ok: true, result: result, mirror_delivery: 'WORKER_WAIT_UNTIL'});
  }
  try {
    return sccJsonResponse_({
      ok: true,
      result: result,
      mirror_snapshot: sccBuildSqliteMirrorSnapshotUnlocked_(spreadsheet)
    });
  } catch (error) {
    return sccJsonResponse_({
      ok: true,
      result: result,
      mirror_snapshot_error: sccSanitizeError_(error)
    });
  }
}


function sccVerifyApiRequest_(method, operation, parameters, body) {
  var secret = PropertiesService.getScriptProperties()
    .getProperty('SCC_MCP_SHARED_SECRET');
  var timestamp = String(parameters.ts || '');
  var nonce = String(parameters.nonce || '');
  var signature = String(parameters.sig || '');
  if (!secret || !operation || !timestamp || !nonce || !signature) return false;
  if (!/^\d{10,}$/.test(timestamp) || !/^[A-Za-z0-9_-]{12,160}$/.test(nonce)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  var canonical = sccCanonicalApiRequest_(
    method, operation, parameters, body
  );
  var expected = sccHmacBase64_(canonical, secret);
  if (!sccConstantTimeEqual_(expected, signature)) return false;
  var cache = CacheService.getScriptCache();
  var replayKey = 'scc-mcp-nonce-' + nonce;
  if (cache.get(replayKey)) return false;
  cache.put(replayKey, '1', 300);
  return true;
}


/**
 * Produces a read-only, self-consistent Phase 2 snapshot. The second read
 * detects writes from the separately deployed SCHOOL bridge, whose lock is not
 * shared with this HOME project. No source URL is logged or placed in migration
 * metadata; URLs remain only in the signed snapshot payload where the storage
 * translator can apply the schema's source-locator rules.
 */
function sccBuildSqliteBackfillSnapshot_(spreadsheet) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCC_LITE.LOCK_WAIT_MS)) throw new Error('Snapshot is busy; retry.');
  try {
    return sccBuildSqliteMirrorSnapshotUnlocked_(spreadsheet);
  } finally {
    lock.releaseLock();
  }
}


/** Builds the exact normalized authoritative state while the caller owns any required mutation lock. */
function sccBuildSqliteMirrorSnapshotUnlocked_(spreadsheet) {
  return sccBuildConsistentSqliteSnapshot_(
    function() { return sccReadSqliteBackfillState_(spreadsheet); },
    sccSqliteSnapshotHash_,
    new Date().toISOString()
  );
}


/** Pure double-read consistency primitive used by the lock-free mirror snapshot. */
function sccBuildConsistentSqliteSnapshot_(readState, hashState, capturedAt) {
  var first = readState();
  var firstHash = hashState(first);
  var second = readState();
  var secondHash = hashState(second);
  if (firstHash !== secondHash) throw new Error('Source changed during snapshot; retry.');
  return {
    version: 1,
    captured_at: capturedAt,
    source_hash: secondHash,
    consistency: 'DOUBLE_READ_MATCH',
    data: second
  };
}


function sccReadSqliteBackfillState_(spreadsheet) {
  var homeRows = sccReadObjects_(spreadsheet, 'HomeSourceCache', SCC_LITE.HEADERS.HomeSourceCache);
  var schoolRows = sccReadObjects_(spreadsheet, 'SchoolSourceCache', SCC_LITE.HEADERS.SchoolSourceCache);
  var sourceTargets = sccReadObjects_(spreadsheet, 'SourceTargets', SCC_LITE.HEADERS.SourceTargets);
  var sourceRows = sccSelectCurrentSourceRows_(homeRows, schoolRows);
  var system = sccReadSystemMap_(spreadsheet);
  var today = sccTodayKey_();
  var now = new Date();
  return sccSqliteJsonSafe_({
    courses: sccReadObjects_(spreadsheet, 'Courses', SCC_LITE.HEADERS.Courses),
    source_targets: sourceTargets,
    source_context: sourceRows.map(function(row) {
      var context = sccSourceContextRow_(row);
      context.owner = String(row.cache_owner || '').toUpperCase();
      return context;
    }),
    source_health: sccBuildSourceHealth_(sourceTargets, sourceRows, system, today, now),
    manual_done: sccSelectManualDoneRows_(sccReadObjects_(spreadsheet, 'ManualDone', SCC_LITE.HEADERS.ManualDone)),
    lms_courses: sccLmsData_(sccLmsTable_(spreadsheet, 'LmsCourses')),
    course_sources: sccLmsData_(sccLmsTable_(spreadsheet, 'CourseSources')),
    work_items: sccLmsData_(sccLmsTable_(spreadsheet, 'WorkItems')),
    work_evidence: sccLmsData_(sccLmsTable_(spreadsheet, 'WorkEvidence')),
    manual_state: sccLmsData_(sccLmsTable_(spreadsheet, 'ManualState')),
    reconciliation: sccLmsData_(sccLmsTable_(spreadsheet, 'Reconciliation')),
    system_state: sccSqliteOperationalSystemState_(system)
  });
}


function sccSqliteOperationalSystemState_(system) {
  var allowed = [
    'schema_version', 'timezone', 'refresh_interval_minutes',
    'source_discovery_last_attempt', 'source_discovery_last_success',
    'source_discovery_status', 'source_discovery_last_error',
    'home_cache_last_attempt', 'home_cache_last_success', 'home_cache_status',
    'home_cache_last_error', 'home_cache_source_count',
    'school_cache_last_attempt', 'school_cache_last_success',
    'school_cache_status', 'school_cache_last_error',
    'school_owned_source_count', 'school_lms_schema_version',
    'school_lms_status', 'blackboard_ics_status',
    'blackboard_ics_last_attempt_at', 'blackboard_ics_last_success_at',
    'blackboard_ics_last_error', 'blackboard_ics_ttl_seconds'
  ];
  var output = {};
  allowed.forEach(function(key) {
    if (system[key] !== undefined && system[key] !== null && system[key] !== '') {
      output[key] = sccApiValue_(system[key]);
    }
  });
  return output;
}


function sccSqliteJsonSafe_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') return sccApiValue_(value);
  if (Array.isArray(value)) return value.map(sccSqliteJsonSafe_);
  if (value && typeof value === 'object') {
    var output = {};
    Object.keys(value).sort().forEach(function(key) { output[key] = sccSqliteJsonSafe_(value[key]); });
    return output;
  }
  return value === undefined ? '' : value;
}


function sccSqliteSnapshotHash_(state) {
  return sccApiBodySha256Hex_(JSON.stringify(state));
}


function sccCanonicalApiRequest_(method, operation, parameters, body) {
  return [
    String(method).toUpperCase(), operation, String(parameters.from || ''),
    String(parameters.to || ''), String(parameters.ts || ''),
    String(parameters.nonce || ''), sccApiBodySha256Hex_(body)
  ].join('\n');
}


/** Hash the exact request text as UTF-8 so large bodies never enter HMAC input. */
function sccApiBodySha256Hex_(body) {
  var text = body === null || body === undefined ? '' : String(body);
  var bytes = Utilities.newBlob(
    text, 'text/plain', 'scc-api-request-body'
  ).getBytes();
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, bytes
  );
  var hex = '';
  for (var index = 0; index < digest.length; index += 1) {
    var byte = Number(digest[index]);
    if (byte < 0) byte += 256;
    hex += ('0' + byte.toString(16)).slice(-2);
  }
  return hex;
}


function sccHmacBase64_(value, secret) {
  return Utilities.base64Encode(
    Utilities.computeHmacSha256Signature(String(value), String(secret))
  ).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}


function sccConstantTimeEqual_(left, right) {
  left = String(left || '');
  right = String(right || '');
  if (left.length !== right.length) return false;
  var difference = 0;
  for (var index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}


function sccParseApiBody_(body) {
  var parsed;
  try {
    parsed = JSON.parse(String(body || '{}'));
  } catch (error) {
    throw new Error('Request body was not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request body was not an object.');
  }
  return parsed;
}


function sccBuildContext_(spreadsheet, requestedFrom, requestedTo) {
  var startedAtMs = Date.now();
  var today = sccTodayKey_();
  var from = requestedFrom || sccAddDaysKey_(today, -7);
  var to = requestedTo || sccAddDaysKey_(today, 7);
  if (!sccIsDateKey_(from) || !sccIsDateKey_(to) || from > to) {
    throw new Error('Context range must use YYYY-MM-DD dates.');
  }
  if (sccDaySpan_(from, to) > SCC_LITE.MAX_WINDOW_DAYS) {
    throw new Error('Context range is too large.');
  }

  var coursesReadStartedAtMs = Date.now();
  var configuredCourses = [];
  var configuredCoursesError = '';
  try {
    configuredCourses = sccReadEnabledCourses_(spreadsheet).map(function(course) {
      return {
        course_name: course.course_name,
        section_id: course.section_id,
        course_id: course.course_id
      };
    });
  } catch (courseReadError) {
    configuredCoursesError = sccSanitizeError_(courseReadError);
  }
  var configuredCoursesReadMs = Date.now() - coursesReadStartedAtMs;
  var readStartedAtMs = Date.now();
  var homeSourceRows = sccReadObjects_(
    spreadsheet, 'HomeSourceCache', SCC_LITE.HEADERS.HomeSourceCache
  );
  var homeSourceReadMs = Date.now() - readStartedAtMs;
  readStartedAtMs = Date.now();
  var schoolSourceRows = sccReadObjects_(
    spreadsheet, 'SchoolSourceCache', SCC_LITE.HEADERS.SchoolSourceCache
  );
  var schoolSourceReadMs = Date.now() - readStartedAtMs;
  var sourceProcessingStartedAtMs = Date.now();
  var sourceRows = sccSelectCurrentSourceRows_(homeSourceRows, schoolSourceRows);
  var sourceSelectionMs = Date.now() - sourceProcessingStartedAtMs;
  var cachedHealthState = sccCombineCachedHealthState_(homeSourceRows, schoolSourceRows);
  var sourceTargets = cachedHealthState.targets;
  var sourceSystem = cachedHealthState.system;
  // Preserve health during the first deployment window before both background
  // jobs have materialized their compact state. Steady-state requests never
  // enter these compatibility reads.
  if (!cachedHealthState.hasHomeState) {
    sourceTargets = sccReadObjects_(
      spreadsheet, 'SourceTargets', SCC_LITE.HEADERS.SourceTargets
    );
  }
  if (!cachedHealthState.hasHomeState || !cachedHealthState.hasSchoolState) {
    sourceSystem = sccReadSystemMap_(spreadsheet);
  }
  var sourceHealthStartedAtMs = Date.now();
  var sourceHealth = sccBuildSourceHealth_(
    sourceTargets, sourceRows, sourceSystem, today, new Date()
  );
  var sourceHealthBuildMs = Date.now() - sourceHealthStartedAtMs;
  var sourceContextStartedAtMs = Date.now();
  var sourceContext = sourceRows.filter(function(row) {
    var dateKey = sccDateKeyFromValue_(row.date);
    return dateKey && dateKey >= from && dateKey <= to;
  }).map(sccSourceContextRow_).sort(function(left, right) {
    return left.date.localeCompare(right.date) || left.course_name.localeCompare(right.course_name);
  }).slice(0, SCC_LITE.MAX_CONTEXT_ROWS);
  var sourceContextBuildMs = Date.now() - sourceContextStartedAtMs;
  var sourceProcessingMs = sourceSelectionMs + sourceHealthBuildMs + sourceContextBuildMs;

  readStartedAtMs = Date.now();
  var manualDoneRows = sccReadObjects_(
    spreadsheet, 'ManualDone', SCC_LITE.HEADERS.ManualDone
  );
  var manualDoneReadMs = Date.now() - readStartedAtMs;
  var manualDoneProcessingStartedAtMs = Date.now();
  var manualDone = sccSelectManualDoneRows_(manualDoneRows)
    .slice(-SCC_LITE.MAX_MANUAL_ROWS)
    .map(function(row) {
      return {
        item_key: String(row.item_key || ''),
        done: sccTruthy_(row.done),
        marked_at: sccApiValue_(row.marked_at),
        note: String(row.note || ''),
        course_name: String(row.course_name || ''),
        title: String(row.title || '')
      };
    });
  var manualDoneProcessingMs = Date.now() - manualDoneProcessingStartedAtMs;
  return {
    target: {today: today, requested_range: {from: from, to: to}},
    source_context: sourceContext,
    source_health: sourceHealth,
    source_system: sccSourceSystemContext_(sourceSystem),
    manual_done: manualDone,
    configured_courses: configuredCourses,
    configured_courses_error: configuredCoursesError,
    timing_ms: {
      configured_courses_read: configuredCoursesReadMs,
      home_source_read: homeSourceReadMs,
      school_source_read: schoolSourceReadMs,
      source_processing: sourceProcessingMs,
      source_selection: sourceSelectionMs,
      source_health_build: sourceHealthBuildMs,
      source_context_build: sourceContextBuildMs,
      manual_done_read: manualDoneReadMs,
      manual_done_processing: manualDoneProcessingMs,
      backend_total: Date.now() - startedAtMs
    }
  };
}


function sccSelectManualDoneRows_(rows) {
  var byKey = {};
  (rows || []).forEach(function(row, index) {
    var itemKey = String(row.item_key || '').trim();
    var done = sccManualDoneValue_(row.done);
    if (!itemKey || itemKey.length > 240 || done === null) return;
    var candidate = {row: sccCopyObject_(row), time: sccStoredTime_(row.marked_at), index: index};
    candidate.row.item_key = itemKey;
    candidate.row.done = done;
    var current = byKey[itemKey];
    if (!current || candidate.time > current.time ||
        (candidate.time === current.time && candidate.index > current.index)) byKey[itemKey] = candidate;
  });
  return Object.keys(byKey).map(function(itemKey) { return byKey[itemKey]; })
    .sort(function(left, right) { return left.time - right.time || left.index - right.index; })
    .map(function(candidate) { return candidate.row; });
}


function sccManualDoneValue_(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (value === '' || value === null || value === undefined) return null;
  var text = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'y', 'enabled'].indexOf(text) !== -1) return true;
  if (['false', '0', 'no', 'n', 'disabled'].indexOf(text) !== -1) return false;
  return null;
}


function sccStoredTime_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return isNaN(value.getTime()) ? 0 : value.getTime();
  }
  var parsed = Date.parse(String(value || ''));
  return isNaN(parsed) ? 0 : parsed;
}


function sccSourceContextRow_(row) {
  return {
    source_ref: sccSourceRef_(row.cache_owner, row.section_id, row.date),
    section_id: String(row.section_id || ''),
    course_name: String(row.course_name || ''),
    date: sccDateKeyFromValue_(row.date),
    source_title: String(row.source_title || ''),
    source_url: String(row.source_url || ''),
    text: String(row.text || ''),
    manual_note: String(row.ManualNote || ''),
    last_success_at: sccApiValue_(row.last_success_at)
  };
}


function sccIsHealthStateRow_(row) {
  return !String(row && row.section_id || '').trim() &&
    String(row && row.course_name || '') === SCC_LITE.HEALTH_ROW_MARKER;
}


function sccReadCachedHealthState_(rows) {
  var state = {found: false, hasTargets: false, hasSystem: false, targets: [], system: {}};
  (rows || []).some(function(row) {
    if (!sccIsHealthStateRow_(row)) return false;
    try {
      var parsed = JSON.parse(String(row.text || ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1) return true;
      if (Array.isArray(parsed.targets)) {
        state.hasTargets = true;
        state.targets = parsed.targets;
      }
      if (parsed.system && typeof parsed.system === 'object' && !Array.isArray(parsed.system)) {
        state.hasSystem = true;
        state.system = parsed.system;
      }
      state.found = state.hasTargets || state.hasSystem;
    } catch (ignored) {}
    return true;
  });
  return state;
}


function sccCombineCachedHealthState_(homeRows, schoolRows) {
  var home = sccReadCachedHealthState_(homeRows);
  var school = sccReadCachedHealthState_(schoolRows);
  var system = sccCopyObject_(home.system);
  Object.keys(school.system || {}).forEach(function(key) { system[key] = school.system[key]; });
  return {
    hasHomeState: home.hasTargets && home.hasSystem,
    hasSchoolState: school.hasSystem,
    targets: home.targets,
    system: system
  };
}


function sccHealthStateRow_(state, recordedAt) {
  return {
    section_id: '', course_name: SCC_LITE.HEALTH_ROW_MARKER, date: '',
    source_title: '', source_url: '', text: JSON.stringify(state || {}),
    last_success_at: recordedAt || new Date()
  };
}


function sccReplaceHealthStateRow_(rows, state, recordedAt) {
  return (rows || []).filter(function(row) { return !sccIsHealthStateRow_(row); })
    .concat([sccHealthStateRow_(state, recordedAt)]);
}


/** Builds compact per-course health from already-persisted refresh state. */
function sccBuildSourceHealth_(targets, sourceRows, system, today, now) {
  var rowsBySection = {};
  (sourceRows || []).forEach(function(row) {
    var sectionId = String(row.section_id || '').trim();
    if (!sectionId) return;
    if (!rowsBySection[sectionId]) rowsBySection[sectionId] = [];
    rowsBySection[sectionId].push(row);
  });
  var refreshMinutes = Number(system && system.refresh_interval_minutes);
  if (!isFinite(refreshMinutes) || refreshMinutes <= 0) refreshMinutes = 60;
  var freshnessMs = Math.max(180, refreshMinutes * 3) * 60000;
  var health = [];

  (targets || []).forEach(function(target) {
    var sectionId = String(target.section_id || '').trim();
    if (!sectionId) return;
    var cachedRows = rowsBySection[sectionId] || [];
    var cached = cachedRows.reduce(function(latest, row) {
      return !latest || sccSourceRowTime_(row) > sccSourceRowTime_(latest) ? row : latest;
    }, null);
    var targetUrl = String(target.source_url || '');
    var cachedUrl = String(cached && cached.source_url || '');
    var lastSuccessAt = cached ? sccApiValue_(cached.last_success_at) : '';
    var lastSuccessMs = cached ? sccSourceRowTime_(cached) : 0;
    var stale = Boolean(cached && (!lastSuccessMs || now.getTime() - lastSuccessMs > freshnessMs));
    var targetChanged = Boolean(targetUrl && cachedUrl && targetUrl !== cachedUrl);
    var courseName = String(target.course_name || cached && cached.course_name || '');
    var error = sccSourceCourseError_(system, courseName);
    var targetTitle = String(target.source_title || '');
    var period = sccParsePeriod_(targetTitle || String(cached && cached.source_title || ''), now);
    var expired = period.kind === 'DATE_RANGE' && sccPeriodExpired_(period, now);
    var enabled = sccTruthy_(target.enabled);
    var status = 'FRESH';
    var warningCode = '';
    var warningDetail = '';

    if (!enabled) status = 'DISABLED';
    else if (!targetUrl && !cached) status = 'NO_SOURCE';
    else if (error && (targetChanged || !cached || stale || expired)) {
      status = 'REFRESH_FAILED';
      warningCode = 'SOURCE_REFRESH_FAILED';
      warningDetail = error;
    } else if (targetChanged) {
      status = 'ROLLOVER_PENDING';
      warningCode = 'SOURCE_ROLLOVER_PENDING';
      warningDetail = 'The selected target has not produced a successful cache snapshot yet.';
    } else if (!cached) {
      status = 'SOURCE_UNAVAILABLE';
      warningCode = 'SOURCE_UNAVAILABLE';
      warningDetail = 'A source is selected but has not been read successfully.';
    } else if (expired) {
      status = 'ROLLOVER_SUSPECTED';
      warningCode = 'SOURCE_ROLLOVER_SUSPECTED';
      warningDetail = 'The selected source period ended before today.';
    } else if (stale) {
      status = 'STALE';
      warningCode = 'SOURCE_STALE';
      warningDetail = 'The cached source is older than the expected refresh interval.';
    }

    var owner = String(target.owner || '').toUpperCase();
    var lastAttemptAt = owner === 'SCHOOL' ? system.school_cache_last_attempt :
      (owner === 'HOME' ? system.home_cache_last_attempt : system.source_discovery_last_attempt);
    health.push({
      section_id: sectionId,
      course_name: courseName,
      status: status,
      warning_code: warningCode,
      warning_detail: warningDetail,
      current_target: {
        owner: owner,
        source_title: targetTitle,
        source_url: targetUrl
      },
      cached_source: {
        source_title: String(cached && cached.source_title || ''),
        source_url: cachedUrl
      },
      last_attempt_at: sccApiValue_(lastAttemptAt),
      last_success_at: lastSuccessAt
    });
  });
  return health;
}


function sccSourceCourseError_(system, courseName) {
  if (!courseName) return '';
  var prefix = courseName + ':';
  var messages = [
    system && system.source_discovery_last_error,
    system && system.home_cache_last_error,
    system && system.school_cache_last_error
  ];
  for (var index = 0; index < messages.length; index += 1) {
    var parts = String(messages[index] || '').split(' | ');
    for (var partIndex = 0; partIndex < parts.length; partIndex += 1) {
      var part = parts[partIndex].trim();
      if (part.indexOf(prefix) === 0) return part.slice(prefix.length).trim();
    }
  }
  return '';
}


function sccSourceSystemContext_(system) {
  var keys = [
    'source_discovery_last_attempt', 'source_discovery_status',
    'source_discovery_last_error', 'home_cache_last_attempt',
    'home_cache_status', 'home_cache_last_error', 'school_cache_last_attempt',
    'school_cache_status', 'school_cache_last_error'
  ];
  var output = {};
  keys.forEach(function(key) { output[key] = sccApiValue_(system && system[key]); });
  return output;
}


/** Chooses one complete cache snapshot per section so ownership transitions cannot duplicate stale evidence. */
function sccSelectCurrentSourceRows_(homeRows, schoolRows) {
  var bySection = {};
  function addRows(rows, owner) {
    (rows || []).forEach(function(row) {
      var sectionId = String(row.section_id || '').trim();
      if (!sectionId) return;
      if (!bySection[sectionId]) {
        bySection[sectionId] = {
          HOME: {rows: [], invalid: false},
          SCHOOL: {rows: [], invalid: false}
        };
      }
      var snapshot = bySection[sectionId][owner];
      var dateKey = sccDateKeyFromValue_(row.date);
      if (!dateKey || !String(row.text || '').trim()) {
        snapshot.invalid = true;
        return;
      }
      if (row.date === dateKey) {
        snapshot.rows.push(row);
      } else {
        var normalizedRow = sccCopyObject_(row);
        normalizedRow.date = dateKey;
        snapshot.rows.push(normalizedRow);
      }
    });
  }
  addRows(homeRows, 'HOME');
  addRows(schoolRows, 'SCHOOL');

  var selected = [];
  Object.keys(bySection).forEach(function(sectionId) {
    var snapshots = bySection[sectionId];
    var home = snapshots.HOME;
    var school = snapshots.SCHOOL;
    var rows = home.rows;
    var selectedOwner = 'HOME';
    var homeComplete = Boolean(home.rows.length && !home.invalid);
    var schoolComplete = Boolean(school.rows.length && !school.invalid);
    if (homeComplete !== schoolComplete) {
      rows = schoolComplete ? school.rows : home.rows;
      selectedOwner = schoolComplete ? 'SCHOOL' : 'HOME';
    } else if (!rows.length || (school.rows.length &&
        sccSourceSnapshotTime_(school.rows) > sccSourceSnapshotTime_(rows))) {
      rows = school.rows;
      selectedOwner = 'SCHOOL';
    }
    var byDate = {};
    rows.forEach(function(row) {
      var dateKey = row.date;
      var current = byDate[dateKey];
      if (!current || sccSourceRowTime_(row) >= sccSourceRowTime_(current)) byDate[dateKey] = row;
    });
    Object.keys(byDate).sort().forEach(function(dateKey) {
      var selectedRow = sccCopyObject_(byDate[dateKey]);
      selectedRow.cache_owner = selectedOwner;
      selected.push(selectedRow);
    });
  });
  return selected;
}


function sccSourceSnapshotTime_(rows) {
  return (rows || []).reduce(function(latest, row) {
    return Math.max(latest, sccSourceRowTime_(row));
  }, 0);
}


function sccSourceRowTime_(row) {
  return sccStoredTime_(row && row.last_success_at);
}


function sccUpsertManualDone_(spreadsheet, request) {
  // The web app executes as the single HOME account. A user lock serializes
  // completion writes without blocking on the long-running refresh script lock.
  var lock = LockService.getUserLock();
  if (!lock.tryLock(SCC_LITE.LOCK_WAIT_MS)) {
    throw new Error('Another SCC Lite completion update is running.');
  }
  try {
    return sccUpsertManualDoneUnlocked_(spreadsheet, request);
  } finally {
    lock.releaseLock();
  }
}


function sccUpsertManualDoneUnlocked_(spreadsheet, request) {
  var timing = {};
  var itemKey = String(request.item_key || '').trim();
  if (!itemKey || itemKey.length > 240) throw new Error('item_key is required.');
  var sheet = spreadsheet.getSheetByName('ManualDone');
  if (!sheet) throw new Error('Missing required sheet: ManualDone.');
  var stageStartedAtMs = Date.now();
  sccAssertHeader_(sheet, SCC_LITE.HEADERS.ManualDone);
  timing.header_check = Date.now() - stageStartedAtMs;

  stageStartedAtMs = Date.now();
  var lastRow = sheet.getLastRow();
  var matchingRows = [];
  if (lastRow >= 2) {
    var keys = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    keys.forEach(function(row, index) {
      if (String(row[0] || '').trim() === itemKey) matchingRows.push(index + 2);
    });
  }
  var existingMatch = null;
  var targetRow = 0;
  matchingRows.forEach(function(rowNumber) {
    var values = sheet.getRange(rowNumber, 1, 1, SCC_LITE.HEADERS.ManualDone.length).getValues()[0];
    var row = sccRowToObject_(values, SCC_LITE.HEADERS.ManualDone);
    var storedTime = sccStoredTime_(row.marked_at);
    if (!existingMatch || storedTime > existingMatch.storedTime ||
        (storedTime === existingMatch.storedTime && rowNumber > existingMatch.rowNumber)) {
      existingMatch = {row: row, rowNumber: rowNumber, storedTime: storedTime};
    }
  });
  if (existingMatch) targetRow = existingMatch.rowNumber;
  timing.lookup_read = Date.now() - stageStartedAtMs;

  var markedAt = new Date();
  var replacement = {
    item_key: itemKey,
    done: Boolean(request.done),
    marked_at: markedAt,
    note: sccOptionalManualValue_(request, 'note', existingMatch && existingMatch.row, 1000),
    course_name: sccOptionalManualValue_(request, 'course_name', existingMatch && existingMatch.row, 240),
    title: sccOptionalManualValue_(request, 'title', existingMatch && existingMatch.row, 500)
  };
  var safeRow = sccObjectToRow_(replacement, SCC_LITE.HEADERS.ManualDone).map(sccSheetInputValue_);
  stageStartedAtMs = Date.now();
  if (targetRow) sheet.getRange(targetRow, 1, 1, safeRow.length).setValues([safeRow]);
  else {
    targetRow = Math.max(2, lastRow + 1);
    sheet.getRange(targetRow, 1, 1, safeRow.length).setValues([safeRow]);
  }
  timing.write = Date.now() - stageStartedAtMs;

  stageStartedAtMs = Date.now();
  var confirmed = sccRowToObject_(
    sheet.getRange(targetRow, 1, 1, SCC_LITE.HEADERS.ManualDone.length).getValues()[0],
    SCC_LITE.HEADERS.ManualDone
  );
  timing.confirmation = Date.now() - stageStartedAtMs;
  timing.flush = 0;
  return {
    item_key: String(confirmed.item_key || itemKey),
    done: sccTruthy_(confirmed.done),
    marked_at: sccApiValue_(confirmed.marked_at || markedAt),
    note: String(confirmed.note || ''),
    course_name: String(confirmed.course_name || ''),
    title: String(confirmed.title || ''),
    row_action: existingMatch ? 'updated' : 'appended',
    timing_ms: timing
  };
}


function sccSetManualNote_(spreadsheet, request) {
  // HOME refresh uses this same lock, preventing its section replacement from
  // racing a note mutation. The separate SCHOOL bridge also preserves notes
  // during replacement, but cannot share an Apps Script lock across projects.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCC_LITE.LOCK_WAIT_MS)) {
    throw new Error('Another SCC Lite refresh or note update is running.');
  }
  try {
    return sccSetManualNoteUnlocked_(spreadsheet, request);
  } finally {
    lock.releaseLock();
  }
}


function sccSetManualNoteUnlocked_(spreadsheet, request) {
  var timing = {};
  var identity = sccParseSourceRef_(request.source_ref);
  var note = sccCleanManualNote_(request.note);
  var sheetName = identity.owner === 'HOME' ? 'HomeSourceCache' : 'SchoolSourceCache';
  var header = SCC_LITE.HEADERS[sheetName];
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw new Error('Missing required sheet: ' + sheetName + '.');

  var stageStartedAtMs = Date.now();
  sccAssertHeader_(sheet, header);
  timing.header_check = Date.now() - stageStartedAtMs;

  stageStartedAtMs = Date.now();
  var lastRow = sheet.getLastRow();
  var matches = [];
  if (lastRow >= 2) {
    var identityValues = sheet.getRange(2, 1, lastRow - 1, 3).getValues();
    identityValues.forEach(function(row, index) {
      if (String(row[0] || '').trim() === identity.section_id &&
          sccDateKeyFromValue_(row[2]) === identity.date) matches.push(index + 2);
    });
  }
  timing.lookup_read = Date.now() - stageStartedAtMs;
  if (!matches.length) throw new Error('Unknown source_ref. Refresh context and try again.');
  if (matches.length !== 1) throw new Error('Ambiguous source_ref; no note was changed.');

  var noteColumn = header.indexOf('ManualNote') + 1;
  var noteCell = sheet.getRange(matches[0], noteColumn, 1, 1);
  var existing = String(noteCell.getValue() || '').trim();
  var duplicate = sccManualNoteContains_(existing, note);
  var stored = duplicate ? existing : (existing ? existing + '\n' + note : note);
  if (!duplicate && stored.length > SCC_LITE.MAX_MANUAL_NOTE_CHARS) {
    throw new Error('Combined ManualNote is too long.');
  }

  stageStartedAtMs = Date.now();
  if (!duplicate) noteCell.setValue(sccSheetInputValue_(stored));
  timing.write = Date.now() - stageStartedAtMs;

  stageStartedAtMs = Date.now();
  var confirmed = String(noteCell.getDisplayValue() || '');
  timing.confirmation = Date.now() - stageStartedAtMs;
  timing.flush = 0;
  if (!sccManualNoteContains_(confirmed, note)) {
    throw new Error('ManualNote confirmation failed.');
  }
  return {
    source_ref: sccSourceRef_(identity.owner, identity.section_id, identity.date),
    manual_note: confirmed,
    changed: !duplicate,
    timing_ms: timing
  };
}


function sccSourceRef_(owner, sectionId, date) {
  var normalizedOwner = String(owner || '').trim().toUpperCase();
  var section = String(sectionId || '').trim();
  var dateKey = sccDateKeyFromValue_(date);
  if (['HOME', 'SCHOOL'].indexOf(normalizedOwner) === -1 || !section || !dateKey) return '';
  return 'SCCSRC1|' + normalizedOwner + '|' + encodeURIComponent(section) + '|' + dateKey;
}


function sccParseSourceRef_(sourceRef) {
  var parts = String(sourceRef || '').split('|');
  if (parts.length !== 4 || parts[0] !== 'SCCSRC1' ||
      ['HOME', 'SCHOOL'].indexOf(parts[1]) === -1 || !sccIsDateKey_(parts[3])) {
    throw new Error('Malformed source_ref.');
  }
  var section;
  try { section = decodeURIComponent(parts[2]).trim(); } catch (error) {
    throw new Error('Malformed source_ref.');
  }
  if (!section || section.length > 80 || sccSourceRef_(parts[1], section, parts[3]) !== sourceRef) {
    throw new Error('Malformed source_ref.');
  }
  return {owner: parts[1], section_id: section, date: parts[3]};
}


function sccCleanManualNote_(value) {
  var note = String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
  if (!note) throw new Error('note is required.');
  if (note.length > SCC_LITE.MAX_MANUAL_NOTE_CHARS) throw new Error('note is too long.');
  return note;
}


function sccManualNoteContains_(existing, note) {
  var normalizedNote = sccCleanManualNote_(note);
  return String(existing || '').split(/\r?\n/).some(function(line) {
    return String(line || '').replace(/\s+/g, ' ').trim() === normalizedNote;
  });
}


function sccMergeManualDoneRows_(rows, replacement) {
  var itemKey = String(replacement && replacement.item_key || '').trim();
  if (!itemKey) throw new Error('A replacement item_key is required.');
  return (rows || []).filter(function(row) {
    var currentKey = String(row.item_key || '').trim();
    return currentKey && currentKey !== itemKey;
  }).concat([replacement]);
}


function sccOptionalManualValue_(request, key, existing, limit) {
  if (Object.prototype.hasOwnProperty.call(request, key)) {
    return String(request[key] === null || request[key] === undefined ? '' : request[key]).slice(0, limit);
  }
  return String(existing && existing[key] !== undefined ? existing[key] : '').slice(0, limit);
}


/** Refreshes one course without touching any legacy generated-data tab. */
function sccRefreshCourse_(spreadsheet, client, course, previous, now, startedAtMs) {
  var candidates;
  var discoveryWarning = '';
  try {
    candidates = sccDiscoverGoogleCandidates_(client, course, startedAtMs);
  } catch (error) {
    discoveryWarning = 'Discovery failed; retained the existing target.';
    if (!previous || !previous.source_url) throw error;
    candidates = [];
  }

  var selection = sccSelectSource_(candidates, previous, now);
  var candidate = selection.candidate;
  if (!candidate && previous && previous.source_url) {
    candidate = sccSourceTargetCandidate_(previous, now);
    selection.reason = 'Retained the existing authoritative source.';
  }
  if (!candidate) {
    sccEnsureBlankSourceTarget_(spreadsheet, course);
    return {
      discoveryOk: !discoveryWarning,
      cacheUpdated: false,
      owner: '',
      warning: discoveryWarning || selection.reason
    };
  }

  var sameAsPrevious = previous &&
    String(previous.source_url || '') === String(candidate.google_url || '');
  var access = sccResolveGoogleAccess_(candidate, previous, sameAsPrevious);
  candidate.google_type = access.sourceType || candidate.google_type || 'UNKNOWN';

  if (access.owner === 'HOME') {
    if (!sccHasRuntime_(startedAtMs, SCC_LITE.COMMIT_RESERVE_MS)) {
      throw new Error('Runtime cutoff before HOME source read.');
    }
    try {
      var extracted = sccExtractGoogleSource_(candidate);
      var units = sccExtractStructuralUnits_(extracted, now);
      if (!units.length) throw new Error('HOME source contained no dated source units.');
      candidate.title = extracted.title || candidate.title;
      sccUpsertCacheRows_(spreadsheet, 'HomeSourceCache', SCC_LITE.HEADERS.HomeSourceCache,
        course, candidate, units, now);
      sccUpsertSourceTarget_(spreadsheet, course, candidate, 'HOME');
      return {discoveryOk: !discoveryWarning, cacheUpdated: true, owner: 'HOME', warning: discoveryWarning};
    } catch (error) {
      if (!sccIsGoogleAccessDenied_(error)) throw error;
      access.owner = 'SCHOOL';
    }
  }

  // HOME discovery can identify a source that only the SCHOOL account can open.
  // The bridge will read it later; HOME never writes SchoolSourceCache.
  sccUpsertSourceTarget_(spreadsheet, course, candidate, 'SCHOOL');
  return {
    discoveryOk: !discoveryWarning,
    cacheUpdated: false,
    owner: 'SCHOOL',
    warning: discoveryWarning || selection.reason
  };
}


/** OAuth 1.0 two-legged PLAINTEXT Schoology client. GET only. */
function SccSchoologyClient_(consumerKey, consumerSecret) {
  this.consumerKey = consumerKey;
  this.consumerSecret = consumerSecret;
}


SccSchoologyClient_.prototype.makeAuthorizationHeader = function() {
  var values = [
    ['oauth_consumer_key', this.consumerKey],
    ['oauth_token', ''],
    ['oauth_nonce', Utilities.getUuid().replace(/-/g, '')],
    ['oauth_timestamp', String(Math.floor(Date.now() / 1000))],
    ['oauth_signature_method', 'PLAINTEXT'],
    ['oauth_signature', this.consumerSecret + '&'],
    ['oauth_version', '1.0']
  ];
  return 'OAuth ' + values.map(function(pair) {
    return sccOAuthEncode_(pair[0]) + '="' + sccOAuthEncode_(pair[1]) + '"';
  }).join(', ');
};


SccSchoologyClient_.prototype.getJson = function(url) {
  var currentUrl = sccResolveSchoologyUrl_(url, SCC_LITE.API_BASE + '/');
  var redirects = 0;
  while (true) {
    if (redirects > 5) throw new Error('Too many Schoology redirects.');
    var response;
    try {
      response = UrlFetchApp.fetch(currentUrl, {
        method: 'get',
        headers: {
          Authorization: this.makeAuthorizationHeader(),
          Accept: 'application/json'
        },
        followRedirects: false,
        muteHttpExceptions: true
      });
    } catch (error) {
      throw new Error('Schoology network request failed.');
    }
    var code = response.getResponseCode();
    if ([301, 302, 303, 307, 308].indexOf(code) !== -1) {
      var headers = response.getAllHeaders ? response.getAllHeaders() : response.getHeaders();
      var location = headers.Location || headers.location;
      if (!location) throw new Error('Schoology redirect had no Location header.');
      currentUrl = sccResolveSchoologyUrl_(String(location), currentUrl);
      redirects += 1;
      // The next loop creates a completely new nonce and timestamp.
      continue;
    }
    if (code < 200 || code >= 300) {
      var httpError = new Error('Schoology HTTP ' + code + '.');
      httpError.httpCode = code;
      throw httpError;
    }
    var payload;
    try {
      payload = JSON.parse(response.getContentText());
    } catch (error) {
      throw new Error('Malformed Schoology JSON.');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Unexpected Schoology response schema.');
    }
    return payload;
  }
};


SccSchoologyClient_.prototype.getAll = function(url, collectionKey) {
  var all = [];
  var nextUrl = sccWithQuery_(sccWithQuery_(url, 'limit', SCC_LITE.PAGE_SIZE), 'start', 0);
  var visited = {};
  while (nextUrl) {
    nextUrl = sccResolveSchoologyUrl_(nextUrl, SCC_LITE.API_BASE + '/');
    if (visited[nextUrl]) throw new Error('Schoology pagination loop detected.');
    visited[nextUrl] = true;
    var payload = this.getJson(nextUrl);
    var page = payload[collectionKey] === undefined ? [] : sccNormalizeArray_(payload[collectionKey]);
    page.forEach(function(item) { all.push(item); });
    var total = Number(payload.total);
    if (!isFinite(total) || total < 0) total = all.length;
    var links = payload.links || {};
    var linkedNext = links.next || links.next_page || '';
    if (linkedNext) nextUrl = linkedNext;
    else if (all.length < total) {
      if (!page.length) throw new Error('Schoology pagination ended early.');
      nextUrl = sccWithQuery_(nextUrl, 'start', all.length);
    } else nextUrl = '';
  }
  return all;
};


/** Recursively traverses all folders/materials and collects Google links. */
function sccDiscoverGoogleCandidates_(client, course, startedAtMs) {
  var state = {
    candidates: [], folderPaths: {'0': []}, visitedFolders: {},
    materialCount: 0, order: 0
  };
  var rootUrl = SCC_LITE.API_BASE + '/courses/' + encodeURIComponent(course.section_id) + '/folder/0';
  sccWalkFolder_(client, rootUrl, [], state, startedAtMs);
  var sectionBase = SCC_LITE.API_BASE + '/sections/' + encodeURIComponent(course.section_id);
  ['documents', 'pages'].forEach(function(collection) {
    var values = client.getAll(sectionBase + '/' + collection, collection.slice(0, -1));
    values.forEach(function(material) { sccCollectFromDetailedMaterial_(material, state, collection); });
  });
  return sccDedupeCandidates_(state.candidates);
}


function sccWalkFolder_(client, folderUrl, parentPath, state, startedAtMs) {
  if (!sccHasRuntime_(startedAtMs, SCC_LITE.COMMIT_RESERVE_MS)) throw new Error('Runtime cutoff during material scan.');
  var resolvedUrl = sccResolveSchoologyUrl_(folderUrl, SCC_LITE.API_BASE + '/');
  if (state.visitedFolders[resolvedUrl]) return;
  state.visitedFolders[resolvedUrl] = true;
  var payload = client.getJson(resolvedUrl);
  var folderItems = payload['folder-item'] === undefined ? [] : sccNormalizeArray_(payload['folder-item']);
  if (payload.self) {
    sccCollectGoogleUrls_(payload.self, {
      title: String(payload.self.title || ''), materialId: String(payload.self.id || ''),
      path: parentPath.join(' / '), order: state.order++
    }, state.candidates);
  }
  folderItems.forEach(function(item) {
    state.materialCount += 1;
    if (state.materialCount > SCC_LITE.MATERIAL_LIMIT) throw new Error('Schoology material safety limit exceeded.');
    var title = String(item.title || '');
    var itemPathParts = parentPath.concat(title ? [title] : []);
    var materialId = String(item.id || '');
    sccCollectGoogleUrls_(item, {
      title: title, materialId: materialId, path: itemPathParts.join(' / '), order: state.order++
    }, state.candidates);
    if (String(item.type || '').toLowerCase() === 'folder') {
      state.folderPaths[materialId] = itemPathParts;
      if (!item.location) throw new Error('Schoology folder had no API location.');
      sccWalkFolder_(client, item.location, itemPathParts, state, startedAtMs);
    }
  });
}


function sccCollectFromDetailedMaterial_(material, state, materialType) {
  var folderId = String(material.folder_id || material.course_fid || '0');
  var parent = state.folderPaths[folderId] || [];
  var title = String(material.title || '');
  sccCollectGoogleUrls_(material, {
    title: title, materialId: String(material.id || ''),
    path: parent.concat(title ? [title] : []).join(' / '),
    materialType: materialType, order: state.order++
  }, state.candidates);
}


function sccCollectGoogleUrls_(value, context, output) {
  sccWalkScalars_(value, function(scalar) {
    if (typeof scalar !== 'string') return;
    sccExtractGoogleUrls_(scalar).forEach(function(url) {
      var normalized = sccNormalizeGoogleUrl_(url);
      if (!normalized) return;
      output.push({
        google_url: normalized.googleUrl,
        google_file_id: normalized.fileId,
        google_type: normalized.googleType,
        title: context.title || '',
        schoology_material_id: context.materialId || '',
        schoology_path: context.path || context.title || '',
        order: context.order || 0
      });
    });
  });
}


function sccWalkScalars_(value, callback) {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') return callback(value);
  if (Array.isArray(value)) {
    value.forEach(function(item) { sccWalkScalars_(item, callback); });
    return;
  }
  if (typeof value === 'object') Object.keys(value).forEach(function(key) { sccWalkScalars_(value[key], callback); });
}


function sccExtractGoogleUrls_(text) {
  var decoded = String(text)
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&')
    .replace(/&#x2f;/gi, '/')
    .replace(/&#47;/gi, '/')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  try {
    if (/%(?:2f|3a)/i.test(decoded)) decoded += ' ' + decodeURIComponent(decoded);
  } catch (ignored) {}
  var matches = decoded.match(/https?:\/\/(?:docs|drive)\.google\.com\/[^\s"'<>\)]+/gi) || [];
  return matches.map(function(url) { return url.replace(/[.,;:]+$/, ''); });
}


function sccNormalizeGoogleUrl_(url) {
  var clean = String(url || '').replace(/&amp;/gi, '&');
  var match = clean.match(/^https?:\/\/docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]+)/i);
  if (match) {
    var typeByPath = {document: 'DOC', spreadsheets: 'SHEET', presentation: 'SLIDES'};
    var type = typeByPath[match[1].toLowerCase()];
    var segment = type === 'DOC' ? 'document' : (type === 'SHEET' ? 'spreadsheets' : 'presentation');
    return {fileId: match[2], googleType: type, googleUrl: 'https://docs.google.com/' + segment + '/d/' + match[2] + '/edit'};
  }
  match = clean.match(/^https?:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/i) ||
    clean.match(/^https?:\/\/drive\.google\.com\/(?:open|uc)\?(?:[^#&]*&)*id=([A-Za-z0-9_-]+)/i);
  if (match) return {fileId: match[1], googleType: 'UNKNOWN', googleUrl: 'https://drive.google.com/open?id=' + match[1]};
  return null;
}


function sccDedupeCandidates_(candidates) {
  var byId = {};
  candidates.forEach(function(candidate) {
    var current = byId[candidate.google_file_id];
    if (!current || sccContextSignal_(candidate) > sccContextSignal_(current)) byId[candidate.google_file_id] = candidate;
  });
  return Object.keys(byId).map(function(id) { return byId[id]; });
}


function sccContextSignal_(candidate) {
  var text = (candidate.title + ' ' + candidate.schoology_path).toLowerCase();
  var score = 0;
  ['syllabus', 'calendar', 'schedule', 'agenda', 'daily', 'weekly', 'week', 'quarter', 'plan', 'outline']
    .forEach(function(word) { if (text.indexOf(word) !== -1) score += 3; });
  return score + Math.min(5, (candidate.schoology_path || '').split('/').length);
}


function sccSelectSource_(candidates, previous, now) {
  var prepared = (candidates || []).map(function(candidate) {
    var copy = sccCopyObject_(candidate);
    copy.period = sccParsePeriod_((candidate.title || '') + ' ' + (candidate.schoology_path || ''), now);
    copy.score = sccScoreSource_(copy, previous, now);
    return copy;
  }).sort(function(left, right) { return right.score - left.score || (left.order || 0) - (right.order || 0); });
  var best = prepared.length ? prepared[0] : null;
  var previousCandidate = null;
  var previousWasDiscovered = false;
  if (previous && previous.source_url) {
    var previousNormalized = sccNormalizeGoogleUrl_(previous.source_url);
    if (previousNormalized) {
      prepared.some(function(candidate) {
        if (candidate.google_file_id === previousNormalized.fileId) {
          previousCandidate = candidate;
          previousWasDiscovered = true;
          return true;
        }
        return false;
      });
      if (!previousCandidate) {
        previousCandidate = sccSourceTargetCandidate_(previous, now);
        if (previousCandidate) previousCandidate.score = sccScoreSource_(previousCandidate, previous, now);
      }
    }
  }
  if (previousCandidate) {
    if (!previousWasDiscovered && best &&
        best.google_file_id !== previousCandidate.google_file_id &&
        sccSameSourceTitle_(best.title, previousCandidate.title) &&
        best.score >= SCC_LITE.SOURCE_SCORE_MINIMUM) {
      return {candidate: best, reason: 'Selected the replacement document for the same authoritative source.'};
    }
    var nextRotationCandidate = null;
    prepared.some(function(candidate) {
      if (candidate.google_file_id === previousCandidate.google_file_id ||
          !sccIsNextPeriodRotation_(previousCandidate.period, candidate.period, now)) return false;
      nextRotationCandidate = candidate;
      return true;
    });
    if (nextRotationCandidate) {
      return {candidate: nextRotationCandidate, reason: 'Selected the clear next authoritative period after the previous period expired.'};
    }
    if (!best || best.google_file_id === previousCandidate.google_file_id) return {candidate: previousCandidate, reason: 'Previous source remains current.'};
    if (sccPeriodContains_(previousCandidate.period, now) && !sccPeriodContains_(best.period, now)) return {candidate: previousCandidate, reason: 'Kept the source whose period contains today.'};
    var confidentRotation = (sccPeriodContains_(best.period, now) && sccPeriodExpired_(previousCandidate.period, now)) ||
      sccIsNextPeriodRotation_(previousCandidate.period, best.period, now);
    if (!confidentRotation && best.score < previousCandidate.score + SCC_LITE.SOURCE_SWITCH_MARGIN) return {candidate: previousCandidate, reason: 'Kept the known-good source because the replacement was ambiguous.'};
  }
  if (best && best.score >= SCC_LITE.SOURCE_SCORE_MINIMUM) {
    return {candidate: best, reason: previousCandidate ? 'Selected a confidently better current source.' : 'Selected the highest-confidence current source.'};
  }
  return {candidate: null, reason: prepared.length ? 'Google links were found, but no source was confidently authoritative.' : 'No Google source was found in Schoology materials.'};
}


function sccSameSourceTitle_(left, right) {
  var normalize = function(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  };
  var leftTitle = normalize(left);
  return Boolean(leftTitle && leftTitle === normalize(right));
}


function sccIsNextPeriodRotation_(previousPeriod, nextPeriod, now) {
  if (!previousPeriod || !nextPeriod || previousPeriod.kind !== 'DATE_RANGE' || nextPeriod.kind !== 'DATE_RANGE') return false;
  if (!sccPeriodExpired_(previousPeriod, now) || !nextPeriod.start || nextPeriod.start <= now) return false;
  return sccDayDistance_(now, nextPeriod.start) <= 2 &&
    sccDayDistance_(previousPeriod.end, nextPeriod.start) <= 3;
}


function sccScoreSource_(candidate, previous, now) {
  var text = ((candidate.title || '') + ' ' + (candidate.schoology_path || '')).toLowerCase();
  var weights = {syllabus: 58, calendar: 56, schedule: 54, agenda: 42, daily: 22, weekly: 20, week: 14, quarter: 20, plan: 12, outline: 10};
  var score = 0;
  Object.keys(weights).forEach(function(word) { if (text.indexOf(word) !== -1) score += weights[word]; });
  if (candidate.google_type === 'UNKNOWN') score -= 8;
  if (previous && String(previous.source_url || '').indexOf(candidate.google_file_id || candidate.fileId || '') !== -1) score += 28;
  if (candidate.period && candidate.period.kind === 'DATE_RANGE') {
    if (sccPeriodContains_(candidate.period, now)) score += 105;
    else if (candidate.period.start > now) score -= 25 + Math.min(60, sccDayDistance_(now, candidate.period.start) * 3);
    else score -= 18 + Math.min(70, sccDayDistance_(candidate.period.end, now) * 3);
  } else if (candidate.period && candidate.period.kind === 'QUARTER') score += candidate.period.quarter === sccCurrentQuarter_(now) ? 55 : -22;
  else if (candidate.period && candidate.period.kind === 'ACADEMIC_YEAR') score += sccPeriodContains_(candidate.period, now) ? 45 : -30;
  score += Math.max(0, 4 - Math.min(4, Math.floor((candidate.order || 0) / 20)));
  return score;
}


function sccSourceTargetCandidate_(target, now) {
  var normalized = sccNormalizeGoogleUrl_(target.source_url);
  if (!normalized) return null;
  return {
    google_url: normalized.googleUrl, google_file_id: normalized.fileId,
    google_type: String(target.source_type || normalized.googleType || 'UNKNOWN'),
    title: String(target.source_title || ''), schoology_material_id: '',
    schoology_path: '', order: 0, period: sccParsePeriod_(String(target.source_title || ''), now)
  };
}


function sccParsePeriod_(text, now) {
  var range = String(text).match(/\b(1[0-2]|0?[1-9])\s*\/\s*([0-3]?\d)\s*(?:-|–|—|to|through)\s*(1[0-2]|0?[1-9])\s*\/\s*([0-3]?\d)\b/i);
  if (range) {
    var best = null;
    [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].forEach(function(year) {
      var start = sccDateAtNoon_(year, Number(range[1]), Number(range[2]));
      var endYear = Number(range[3]) < Number(range[1]) ? year + 1 : year;
      var end = sccDateAtNoon_(endYear, Number(range[3]), Number(range[4]));
      if (!sccValidCalendarDate_(start, year, Number(range[1]), Number(range[2])) || !sccValidCalendarDate_(end, endYear, Number(range[3]), Number(range[4]))) return;
      var distance = now < start ? start - now : (now > end ? now - end : 0);
      if (!best || distance < best.distance) best = {start: start, end: end, distance: distance};
    });
    if (best) return {kind: 'DATE_RANGE', label: range[0], start: best.start, end: best.end};
  }
  var quarter = String(text).match(/\bquarter\s*#?\s*([1-4])\b/i);
  if (quarter) return {kind: 'QUARTER', label: 'Quarter #' + quarter[1], quarter: Number(quarter[1])};
  var academic = String(text).match(/\b(20\d{2})\s*[-–_]\s*(?:20)?(\d{2,4})\b/);
  if (academic) {
    var startYear = Number(academic[1]);
    var rawEnd = String(academic[2]);
    var endYear = rawEnd.length === 2 ? Number(String(startYear).slice(0, 2) + rawEnd) : Number(rawEnd);
    if (endYear === startYear + 1) return {kind: 'ACADEMIC_YEAR', label: startYear + '-' + endYear, start: sccDateAtNoon_(startYear, 7, 1), end: sccDateAtNoon_(endYear, 6, 30)};
  }
  return {kind: 'NONE', label: '', start: null, end: null};
}


function sccClassifyGoogleAccess_(candidate) {
  var id = candidate.google_file_id;
  var type = String(candidate.google_type || 'UNKNOWN').toUpperCase();
  try {
    if (type === 'DOC') DocumentApp.openById(id).getName();
    else if (type === 'SHEET') SpreadsheetApp.openById(id).getName();
    else if (type === 'SLIDES') SlidesApp.openById(id).getName();
    else {
      var mime = DriveApp.getFileById(id).getMimeType();
      if (mime === MimeType.GOOGLE_DOCS) { DocumentApp.openById(id).getName(); type = 'DOC'; }
      else if (mime === MimeType.GOOGLE_SHEETS) { SpreadsheetApp.openById(id).getName(); type = 'SHEET'; }
      else if (mime === MimeType.GOOGLE_SLIDES) { SlidesApp.openById(id).getName(); type = 'SLIDES'; }
      else throw new Error('Unsupported Google Workspace source type.');
    }
    return {owner: 'HOME', sourceType: type};
  } catch (error) {
    if (sccIsGoogleAccessDenied_(error)) return {owner: 'SCHOOL', sourceType: type};
    throw error;
  }
}


/** Rotating replacements for an established SCHOOL source stay on the SCHOOL bridge. */
function sccResolveGoogleAccess_(candidate, previous, sameAsPrevious) {
  if (previous && String(previous.owner || '').toUpperCase() === 'SCHOOL') {
    return {
      owner: 'SCHOOL',
      sourceType: String(
        sameAsPrevious ? previous.source_type || candidate.google_type || 'UNKNOWN' :
          candidate.google_type || 'UNKNOWN'
      ).toUpperCase()
    };
  }
  return sccClassifyGoogleAccess_(candidate);
}


function sccIsGoogleAccessDenied_(error) {
  var message = error && error.message ? error.message : String(error || '');
  return /(?:do not|does not|don't) have permission|permission denied|access denied|not authorized|authorization is required|insufficient permissions|action not allowed/i.test(message);
}


function sccExtractGoogleSource_(candidate) {
  var type = String(candidate.google_type || 'UNKNOWN').toUpperCase();
  if (type === 'DOC') return sccExtractDocumentSource_(candidate.google_file_id);
  if (type === 'SHEET') return sccExtractSheetSource_(candidate.google_file_id);
  if (type === 'SLIDES') return sccExtractSlidesSource_(candidate.google_file_id);
  throw new Error('HOME source type was unknown.');
}


function sccExtractDocumentSource_(fileId) {
  var document = DocumentApp.openById(fileId);
  var blocks = [];
  var tabs = document.getTabs && document.getTabs();
  if (tabs && tabs.length) tabs.forEach(function(tab) { sccReadDocumentTab_(tab, [], blocks); });
  else sccReadDocumentContainer_(document.getBody(), blocks);
  return {googleType: 'DOC', title: document.getName(), blocks: blocks};
}


function sccReadDocumentTab_(tab, parentTitles, output) {
  var path = parentTitles.concat([tab.getTitle()]);
  sccReadDocumentContainer_(tab.asDocumentTab().getBody(), output, path.join(' / '));
  tab.getChildTabs().forEach(function(child) { sccReadDocumentTab_(child, path, output); });
}


function sccReadDocumentContainer_(container, output, tabLabel) {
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
        output.push({
          kind: 'DOC_TABLE_ROW', tableId: tableId, rowIndex: rowIndex,
          cells: cells, anchor: '', text: rowText
        });
      }
    } else if (type === DocumentApp.ElementType.PARAGRAPH || type === DocumentApp.ElementType.LIST_ITEM) {
      var paragraphText = child.asText ? child.asText().getText() : child.getText();
      if (paragraphText && paragraphText.trim()) output.push({
        kind: 'DOC_PARAGRAPH', anchor: paragraphText, text: paragraphText
      });
    }
  }
}


function sccExtractSheetSource_(fileId) {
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
        var valueDate = sccDateKeyFromValue_(values[rowIndex][cellIndex]);
        if (valueDate) { anchor = valueDate; break; }
        if (!anchor && cells[cellIndex]) anchor = cells[cellIndex];
      }
      blocks.push({
        kind: 'SHEET_ROW', sheetName: sheet.getName(), cells: cells,
        valueDates: values[rowIndex].map(sccDateKeyFromValue_), anchor: anchor,
        text: '[Sheet: ' + sheet.getName() + ']\n' + cells.join('\t')
      });
    }
  });
  return {googleType: 'SHEET', title: spreadsheet.getName(), blocks: blocks};
}


function sccExtractSlidesSource_(fileId) {
  var presentation = SlidesApp.openById(fileId);
  var blocks = [];
  presentation.getSlides().forEach(function(slide, index) {
    var text = [];
    slide.getPageElements().forEach(function(element) { sccReadSlideElement_(element, text); });
    var combined = text.join('\n').trim();
    if (combined) blocks.push({kind: 'SLIDE', anchor: text[0] || '', text: '[Slide ' + (index + 1) + ']\n' + combined});
  });
  return {googleType: 'SLIDES', title: presentation.getName(), blocks: blocks};
}


function sccReadSlideElement_(element, output) {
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
    element.asGroup().getChildren().forEach(function(child) { sccReadSlideElement_(child, output); });
  }
}


/** Selects a parser from detected layout, never from course identity. */
function sccExtractStructuralUnits_(extracted, now) {
  var type = String(extracted && extracted.googleType || '').toUpperCase();
  var blocks = extracted && extracted.blocks || [];
  if (type === 'SHEET') return sccRequireStructuralUnits_(sccExtractSpreadsheetUnits_(blocks, now), 'spreadsheet rows');
  if (type === 'DOC') {
    var calendar = sccExtractCalendarGridUnits_(blocks, now);
    if (calendar.recognized) return sccRequireStructuralUnits_(calendar.units, 'calendar grid');
    var table = sccExtractRowTableUnits_(blocks, now);
    if (table.recognized) return sccRequireStructuralUnits_(table.units, 'row-per-date table');
    var standalone = sccExtractDatedUnits_(blocks, now);
    return sccRequireStructuralUnits_(standalone, 'explicitly dated document units');
  }
  if (type === 'SLIDES') return sccRequireStructuralUnits_(sccExtractDatedUnits_(blocks, now), 'dated slides');
  throw new Error('Unsupported source structure or Google source type.');
}


function sccRequireStructuralUnits_(units, label) {
  if (!units || !units.length) throw new Error('Unsupported or ambiguous ' + label + '; retained the previous snapshot.');
  return units;
}


/** Explicit anchors apply only to their own block; dates never carry forward. */
function sccExtractDatedUnits_(blocks, now) {
  var units = [];
  (blocks || []).forEach(function(block) {
    var dateKey = sccParseAnchorDate_(block.anchor, now);
    var text = sccStructuralText_(block.text);
    if (dateKey && text) units.push({date: dateKey, text: text});
  });
  return sccCombineDatedUnits_(units);
}


function sccExtractSpreadsheetUnits_(blocks, now) {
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
    var column = sccDetectSpreadsheetDateColumn_(rows, now);
    if (column === null) return;
    rows.forEach(function(row) {
      var dateKey = sccSpreadsheetCellDate_(row, column, now);
      var text = sccStructuralText_(row.text);
      if (dateKey && text) units.push({date: dateKey, text: text});
    });
  });
  return sccCombineDatedUnits_(units);
}


function sccDetectSpreadsheetDateColumn_(rows, now) {
  var width = (rows || []).reduce(function(maximum, row) {
    return Math.max(maximum, (row.cells || []).length, (row.valueDates || []).length);
  }, 0);
  for (var rowIndex = 0; rowIndex < Math.min(8, rows.length); rowIndex += 1) {
    for (var column = 0; column < width; column += 1) {
      if (!/^date(?:\b|\s|\/|$)/i.test(String((rows[rowIndex].cells || [])[column] || '').trim())) continue;
      if (rows.slice(rowIndex + 1).some(function(row) { return sccSpreadsheetCellDate_(row, column, now); })) return column;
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
      if (sccSpreadsheetCellDate_(row, candidate, now)) dates += 1;
    });
    if (dates >= 2 && dates / nonempty >= 0.6 && (!best || dates > best.dates)) best = {column: candidate, dates: dates};
  }
  return best ? best.column : null;
}


function sccSpreadsheetCellDate_(row, column, now) {
  return String((row.valueDates || [])[column] || '') ||
    sccParseAnchorDate_((row.cells || [])[column], now);
}


function sccDocumentTables_(blocks) {
  var tables = [];
  var byId = {};
  var monthContext = null;
  (blocks || []).forEach(function(block) {
    var heading = sccMonthHeadingFromBlock_(block);
    if (heading) monthContext = heading;
    if (block.kind !== 'DOC_TABLE_ROW' || !block.tableId) return;
    if (!byId[block.tableId]) {
      byId[block.tableId] = {rows: []};
      tables.push(byId[block.tableId]);
    }
    byId[block.tableId].rows.push({
      cells: (block.cells || []).map(String),
      text: String(block.text || ''),
      monthContext: monthContext ? {month: monthContext.month, year: monthContext.year} : null,
      isMonthHeading: Boolean(heading)
    });
  });
  return tables;
}


function sccMonthHeadingFromBlock_(block) {
  var values = block && block.cells ? block.cells : [block && block.text];
  var result = null;
  (values || []).some(function(value) {
    var match = String(value || '').trim().match(/^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})$/i);
    if (!match) return false;
    result = {month: sccMonthNumber_(match[1]), year: Number(match[2])};
    return true;
  });
  return result;
}


function sccExtractCalendarGridUnits_(blocks, now) {
  var tables = sccDocumentTables_(blocks);
  var recognized = tables.some(function(table) { return sccCalendarHeaderIndex_(table.rows) >= 0; });
  if (!recognized) return {recognized: false, units: []};
  var units = [];
  var seenMonth = {};
  tables.forEach(function(table) {
    var headerIndex = sccCalendarHeaderIndex_(table.rows);
    if (headerIndex < 0 && !table.rows.some(function(row) { return row.monthContext; })) return;
    for (var rowIndex = headerIndex >= 0 ? headerIndex + 1 : 0; rowIndex < table.rows.length; rowIndex += 1) {
      var row = table.rows[rowIndex];
      if (!row.monthContext || row.isMonthHeading || sccIsCalendarHeaderRow_(row)) continue;
      var monthKey = row.monthContext.year + '-' + row.monthContext.month;
      var parsedCells = sccParseCalendarDateRow_(row.cells, row.monthContext, now, !seenMonth[monthKey]);
      if (!parsedCells) continue;
      var nextRow = rowIndex + 1 < table.rows.length ? table.rows[rowIndex + 1] : null;
      var hasContentRow = nextRow && !nextRow.isMonthHeading && !sccIsCalendarHeaderRow_(nextRow);
      parsedCells.forEach(function(parsed, column) {
        if (!parsed) return;
        var pieces = [String(row.cells[column] || '').trim()];
        if (hasContentRow) pieces.push(String(nextRow.cells[column] || '').trim());
        var text = sccStructuralText_(pieces.filter(Boolean).join('\n'));
        if (text) units.push({date: parsed.date, text: text});
      });
      seenMonth[monthKey] = true;
      if (hasContentRow) rowIndex += 1;
    }
  });
  return {recognized: recognized, units: sccCombineDatedUnits_(units)};
}


function sccCalendarHeaderIndex_(rows) {
  var found = -1;
  (rows || []).some(function(row, index) {
    if (!sccIsCalendarHeaderRow_(row)) return false;
    found = index;
    return true;
  });
  return found;
}


function sccIsCalendarHeaderRow_(row) {
  return Boolean(row && row.cells && row.cells.filter(function(cell) {
    return /^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)$/i.test(String(cell || '').trim());
  }).length >= 3);
}


function sccParseCalendarDateRow_(cells, context, now, firstRowForMonth) {
  var tokens = (cells || []).map(sccCalendarCellToken_);
  var present = tokens.filter(Boolean);
  if (!context || present.length < 2) return null;
  var rollover = -1;
  for (var index = 1; index < present.length; index += 1) {
    if (present[index].day < present[index - 1].day) {
      if (rollover !== -1 || present[index - 1].day < 27 || present[index].day > 7) return null;
      rollover = index;
    }
  }
  var previousMonth = sccShiftCalendarMonth_(context.month, context.year, -1);
  var nextMonth = sccShiftCalendarMonth_(context.month, context.year, 1);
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
      assigned = {month: token.month, year: token.year || sccRelativeCalendarYear_(token.month, context.month, context.year, now)};
    } else if (tokenIndex && rollover === -1 &&
        (resolved[tokenIndex - 1].month !== context.month || resolved[tokenIndex - 1].year !== context.year)) {
      assigned = {month: resolved[tokenIndex - 1].month, year: resolved[tokenIndex - 1].year};
    }
    var date = sccAnchorDateKey_(assigned.year, assigned.month, token.day);
    if (!date) return;
    resolved.push({date: date, month: assigned.month, year: assigned.year, explicitMonth: Boolean(token.month)});
  });
  if (resolved.length !== present.length) return null;
  for (var dateIndex = 1; dateIndex < resolved.length; dateIndex += 1) {
    if (sccDaySpan_(resolved[dateIndex - 1].date, resolved[dateIndex].date) !== 1) return null;
  }
  var resolvedIndex = 0;
  return tokens.map(function(token) { return token ? resolved[resolvedIndex++] : null; });
}


function sccCalendarCellToken_(value) {
  var text = String(value || '').trim();
  if (!text) return null;
  var named = text.match(/^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:,?\s+(20\d{2}))?(?:\s*[-–—]\s*.*)?$/i);
  if (named) {
    return Number(named[2]) <= 31 ? {day: Number(named[2]), month: sccMonthNumber_(named[1]), year: named[3] ? Number(named[3]) : null} : null;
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


function sccShiftCalendarMonth_(month, year, delta) {
  var shifted = new Date(Date.UTC(Number(year), Number(month) - 1 + Number(delta), 1, 17, 0, 0));
  return {month: shifted.getUTCMonth() + 1, year: shifted.getUTCFullYear()};
}


function sccRelativeCalendarYear_(month, contextMonth, contextYear, now) {
  if (!contextMonth || !contextYear) return sccAnchorYear_(month, now);
  if (month <= 3 && contextMonth >= 10) return Number(contextYear) + 1;
  if (month >= 10 && contextMonth <= 3) return Number(contextYear) - 1;
  return Number(contextYear);
}


function sccExtractRowTableUnits_(blocks, now) {
  var recognized = false;
  var units = [];
  sccDocumentTables_(blocks).forEach(function(table) {
    var dateColumn = sccDetectDateColumn_(table.rows, now);
    if (!dateColumn) return;
    recognized = true;
    table.rows.slice(dateColumn.startRow).forEach(function(row) {
      var dateKey = sccParseAnchorDate_(row.cells[dateColumn.column], now);
      var text = sccStructuralText_(row.text || row.cells.join('\t'));
      if (dateKey && text) units.push({date: dateKey, text: text});
    });
  });
  return {recognized: recognized, units: sccCombineDatedUnits_(units)};
}


function sccDetectDateColumn_(rows, now) {
  if (!rows || !rows.length) return null;
  for (var rowIndex = 0; rowIndex < Math.min(5, rows.length); rowIndex += 1) {
    for (var column = 0; column < rows[rowIndex].cells.length; column += 1) {
      if (!/^date(?:\b|\s|\/|$)/i.test(String(rows[rowIndex].cells[column] || '').trim())) continue;
      var explicitCount = rows.slice(rowIndex + 1).filter(function(row) {
        return sccParseAnchorDate_(row.cells[column], now);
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
      if (sccParseAnchorDate_(value, now)) dates += 1;
    });
    if (dates >= 2 && dates / nonempty >= 0.6 && (!best || dates > best.dates)) {
      best = {column: candidate, startRow: 0, dates: dates};
    }
  }
  return best;
}


function sccCombineDatedUnits_(units) {
  var byDate = {};
  (units || []).forEach(function(unit) {
    if (!unit.date || !unit.text) return;
    if (!byDate[unit.date]) byDate[unit.date] = [];
    if (byDate[unit.date].indexOf(unit.text) === -1) byDate[unit.date].push(unit.text);
  });
  return Object.keys(byDate).sort().map(function(dateKey) {
    return {date: dateKey, text: sccCapContent_(byDate[dateKey].join('\n'))};
  });
}


function sccStructuralText_(value) {
  return String(value || '').replace(/[ \t]+/g, ' ').trim();
}


function sccMonthNumber_(value) {
  var prefix = String(value || '').trim().slice(0, 3).toLowerCase();
  return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(prefix) + 1;
}


function sccParseAnchorDate_(value, now) {
  if (Object.prototype.toString.call(value) === '[object Date]') return isNaN(value.getTime()) ? '' : sccDateKeyFromValue_(value);
  var text = String(value || '').trim();
  if (!text) return '';
  var iso = text.match(/^(20\d{2})[-\/](\d{1,2})[-\/](\d{1,2})(?:\b|\D)/);
  if (iso) return sccAnchorDateKey_(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  var monthNames = 'January|February|March|April|May|June|July|August|September|October|November|December';
  var weekday = '(?:Monday|Mon|Tuesday|Tue|Tues|Tu|Wednesday|Wed|W|Thursday|Thu|Thur|Th|Friday|Fri|F|Saturday|Sat|Sunday|Sun)';
  var month = text.match(new RegExp('^(?:' + weekday + ',?\\s+)?(' + monthNames + ')\\s+(\\d{1,2})(?!\\d)(?:,?\\s+(20\\d{2}))?', 'i'));
  if (month) {
    var monthNumber = 'january february march april may june july august september october november december'.split(' ').indexOf(month[1].toLowerCase()) + 1;
    return sccAnchorDateKey_(month[3] ? Number(month[3]) : sccAnchorYear_(monthNumber, now), monthNumber, Number(month[2]));
  }
  var numeric = text.match(new RegExp('^(?:' + weekday + ',?\\s+)?(\\d{1,2})[\\/-](\\d{1,2})(?:[\\/-](20\\d{2}|\\d{2}))?(?=\\D|$)', 'i'));
  if (numeric) {
    var numericYear = numeric[3] ? Number(numeric[3]) : sccAnchorYear_(Number(numeric[1]), now);
    if (numericYear < 100) numericYear += 2000;
    return sccAnchorDateKey_(numericYear, Number(numeric[1]), Number(numeric[2]));
  }
  return '';
}


function sccAnchorYear_(month, now) {
  var currentYear = Number(Utilities.formatDate(now, SCC_LITE.TIMEZONE, 'yyyy'));
  var currentMonth = Number(Utilities.formatDate(now, SCC_LITE.TIMEZONE, 'M'));
  if (currentMonth >= 8 && month <= 6) return currentYear + 1;
  if (currentMonth <= 6 && month >= 8) return currentYear - 1;
  return currentYear;
}


function sccAnchorDateKey_(year, month, day) {
  var date = sccDateAtNoon_(year, month, day);
  return sccValidCalendarDate_(date, year, month, day) ? Utilities.formatDate(date, SCC_LITE.TIMEZONE, 'yyyy-MM-dd') : '';
}


function sccUpsertCacheRows_(spreadsheet, sheetName, header, course, candidate, units, successAt) {
  var existing = sccReadObjects_(spreadsheet, sheetName, header);
  var replacement = [];
  units.forEach(function(unit) {
    if (!sccIsDateKey_(unit.date) || !String(unit.text || '').trim()) throw new Error('Invalid dated source unit.');
    replacement.push({
      section_id: String(course.section_id), course_name: String(course.course_name), date: String(unit.date),
      source_title: String(candidate.title || ''), source_url: String(candidate.google_url || ''),
      text: sccCapContent_(unit.text), last_success_at: successAt
    });
  });
  var rows = sccBuildSectionSnapshot_(existing, course.section_id, replacement).sort(function(left, right) {
    return String(left.section_id).localeCompare(String(right.section_id)) || String(left.date).localeCompare(String(right.date));
  });
  sccWriteRows_(spreadsheet.getSheetByName(sheetName), header,
    rows.map(function(row) { return sccObjectToRow_(row, header); }));
}


/** Materializes request-time health inputs into the cache sheet during refresh. */
function sccPersistHomeHealthState_(spreadsheet, system) {
  var targets = sccReadObjects_(
    spreadsheet, 'SourceTargets', SCC_LITE.HEADERS.SourceTargets
  ).map(function(target) {
    return {
      enabled: sccTruthy_(target.enabled),
      section_id: String(target.section_id || ''),
      course_name: String(target.course_name || ''),
      owner: String(target.owner || '').toUpperCase(),
      source_type: String(target.source_type || '').toUpperCase(),
      source_title: String(target.source_title || ''),
      source_url: String(target.source_url || '')
    };
  });
  var persistedSystem = sccReadSystemMap_(spreadsheet);
  Object.keys(system || {}).forEach(function(key) { persistedSystem[key] = system[key]; });
  var state = {
    version: 1,
    targets: targets,
    system: persistedSystem
  };
  sccUpsertHealthStateRow_(
    spreadsheet.getSheetByName('HomeSourceCache'), SCC_LITE.HEADERS.HomeSourceCache, state
  );
}


function sccUpsertHealthStateRow_(sheet, header, state) {
  sccAssertHeader_(sheet, header);
  var rowNumber = 0;
  var bodyRows = Math.max(0, sheet.getLastRow() - 1);
  if (bodyRows) {
    var courseNames = sheet.getRange(2, 2, bodyRows, 1).getValues();
    courseNames.some(function(row, index) {
      if (String(row[0] || '') !== SCC_LITE.HEALTH_ROW_MARKER) return false;
      rowNumber = index + 2;
      return true;
    });
  }
  var values = sccObjectToRow_(
    sccHealthStateRow_(state, new Date()), header
  ).map(sccSheetInputValue_);
  if (rowNumber) sheet.getRange(rowNumber, 1, 1, header.length).setValues([values]);
  else sheet.appendRow(values);
  SpreadsheetApp.flush();
}


function sccBuildSectionSnapshot_(existing, sectionId, replacement) {
  var section = String(sectionId || '').trim();
  if (!section || !replacement || !replacement.length) throw new Error('A complete non-empty section snapshot is required.');
  var seen = {};
  var existingByKey = {};
  (existing || []).forEach(function(row) {
    var existingKey = sccCacheKey_(row.section_id, row.date);
    if (existingKey) existingByKey[existingKey] = row;
  });
  replacement.forEach(function(row) {
    var key = sccCacheKey_(row.section_id, row.date);
    if (!key || String(row.section_id || '').trim() !== section || !String(row.text || '').trim()) {
      throw new Error('Invalid replacement cache row.');
    }
    if (seen[key]) throw new Error('Duplicate date in replacement section snapshot.');
    seen[key] = true;
  });
  var nextRows = replacement.map(function(row) {
    var copy = sccCopyObject_(row);
    var existingRow = existingByKey[sccCacheKey_(copy.section_id, copy.date)];
    if (existingRow && Object.prototype.hasOwnProperty.call(existingRow, 'ManualNote')) {
      copy.ManualNote = existingRow.ManualNote;
    }
    return copy;
  });
  return (existing || []).filter(function(row) {
    return String(row.section_id || '').trim() !== section;
  }).concat(nextRows);
}


function sccCacheKey_(sectionId, date) {
  var section = String(sectionId || '').trim();
  var dateKey = sccDateKeyFromValue_(date);
  return section && dateKey ? section + '|' + dateKey : '';
}


function sccUpsertSourceTarget_(spreadsheet, course, candidate, owner) {
  var header = SCC_LITE.HEADERS.SourceTargets;
  var rows = sccReadObjects_(spreadsheet, 'SourceTargets', header);
  var sectionId = String(course.section_id);
  var output = [];
  var replaced = false;
  rows.forEach(function(row) {
    if (String(row.section_id || '') !== sectionId) { output.push(row); return; }
    if (replaced) return;
    replaced = true;
    output.push({enabled: row.enabled, section_id: sectionId, course_name: String(course.course_name), owner: owner,
      source_type: String(candidate.google_type || 'UNKNOWN').toUpperCase(), source_title: String(candidate.title || ''),
      source_url: String(candidate.google_url || '')});
  });
  if (!replaced) output.push({enabled: true, section_id: sectionId, course_name: String(course.course_name), owner: owner,
    source_type: String(candidate.google_type || 'UNKNOWN').toUpperCase(), source_title: String(candidate.title || ''), source_url: String(candidate.google_url || '')});
  sccWriteRows_(spreadsheet.getSheetByName('SourceTargets'), header, output.map(function(row) { return sccObjectToRow_(row, header); }));
}


function sccEnsureSourceTargetRows_(spreadsheet, courses) {
  var header = SCC_LITE.HEADERS.SourceTargets;
  var rows = sccReadObjects_(spreadsheet, 'SourceTargets', header);
  var existing = {};
  rows.forEach(function(row) { existing[String(row.section_id || '')] = true; });
  var changed = false;
  courses.forEach(function(course) {
    if (existing[String(course.section_id)]) return;
    changed = true;
    rows.push({enabled: true, section_id: String(course.section_id), course_name: String(course.course_name), owner: '', source_type: '', source_title: '', source_url: ''});
  });
  if (changed) sccWriteRows_(spreadsheet.getSheetByName('SourceTargets'), header, rows.map(function(row) { return sccObjectToRow_(row, header); }));
}


function sccEnsureBlankSourceTarget_(spreadsheet, course) {
  var rows = sccReadObjects_(spreadsheet, 'SourceTargets', SCC_LITE.HEADERS.SourceTargets);
  var found = rows.some(function(row) { return String(row.section_id || '') === String(course.section_id); });
  if (!found) {
    rows.push({enabled: true, section_id: String(course.section_id), course_name: String(course.course_name), owner: '', source_type: '', source_title: '', source_url: ''});
    sccWriteRows_(spreadsheet.getSheetByName('SourceTargets'), SCC_LITE.HEADERS.SourceTargets, rows.map(function(row) { return sccObjectToRow_(row, SCC_LITE.HEADERS.SourceTargets); }));
  }
}


function sccReadEnabledCourses_(spreadsheet) {
  var seen = {};
  return sccReadObjects_(spreadsheet, 'Courses', SCC_LITE.HEADERS.Courses).filter(function(row) { return sccTruthy_(row.enabled); }).map(function(row) {
    if (!row.section_id || !row.course_name) throw new Error('An enabled Courses row is missing course_name or section_id.');
    return {enabled: true, course_name: String(row.course_name), section_id: String(row.section_id), course_id: String(row.course_id || ''), section_title: String(row.section_title || ''), notes: String(row.notes || '')};
  }).filter(function(course) {
    if (seen[course.section_id]) return false;
    seen[course.section_id] = true;
    return true;
  });
}


function sccReadSchoologyAuth_() {
  var properties = PropertiesService.getScriptProperties();
  var consumerKey = properties.getProperty('SCHOOLOGY_CONSUMER_KEY');
  var consumerSecret = properties.getProperty('SCHOOLOGY_CONSUMER_SECRET');
  if (!consumerKey || !consumerSecret) return null;
  return {consumerKey: consumerKey, consumerSecret: consumerSecret};
}


function sccOpenSpreadsheet_() { return SpreadsheetApp.openById(SCC_LITE.SPREADSHEET_ID); }


function sccEnsureWorkbook_(spreadsheet, initializeCourses) {
  Object.keys(SCC_LITE.HEADERS).forEach(function(name) {
    var sheet = spreadsheet.getSheetByName(name);
    var protectedSheet = name === 'Courses' || name === 'ManualDone';
    if (!sheet && protectedSheet && !initializeCourses) throw new Error('Missing protected sheet: ' + name + '. Run setupSccLite().');
    if (!sheet) sheet = spreadsheet.insertSheet(name);
    var header = SCC_LITE.HEADERS[name];
    if (sheet.getLastRow() === 0) {
      if (protectedSheet && !initializeCourses) throw new Error('Protected sheet is empty: ' + name + '. Run setupSccLite().');
      sheet.getRange(1, 1, 1, header.length).setValues([header]);
      if (name === 'Courses' && initializeCourses) sheet.getRange(2, 1, SCC_LITE.DEFAULT_COURSES.length, header.length).setValues(SCC_LITE.DEFAULT_COURSES);
    } else sccAssertHeader_(sheet, header);
  });
  var system = spreadsheet.getSheetByName('_System');
  if (!system) system = spreadsheet.insertSheet('_System');
  if (system.getLastRow() === 0) system.getRange(1, 1, 1, 2).setValues([['key', 'value']]);
}


function sccEnsureSystemDefaults_(spreadsheet) {
  var current = sccReadSystemMap_(spreadsheet);
  var defaults = {schema_version: 3, timezone: SCC_LITE.TIMEZONE, refresh_interval_minutes: 60, source_discovery_status: 'NOT_RUN', home_cache_status: 'NOT_RUN', school_cache_status: 'NOT_RUN'};
  var missing = {};
  Object.keys(defaults).forEach(function(key) { if (current[key] === undefined || current[key] === '') missing[key] = defaults[key]; });
  sccSetSystemValues_(spreadsheet, missing);
}


function sccRetireLegacyHomeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === 'refreshSccLite') ScriptApp.deleteTrigger(trigger);
  });
}


function sccReadObjects_(spreadsheet, sheetName, expectedHeader) {
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw new Error('Missing required sheet: ' + sheetName + '.');
  var lastRow = sheet.getLastRow();
  var values = sheet.getRange(1, 1, Math.max(1, lastRow), expectedHeader.length).getValues();
  sccAssertHeaderValues_(values[0], expectedHeader, sheet.getName());
  if (lastRow < 2) return [];
  return values.slice(1).filter(sccMeaningfulSheetRow_).map(function(row) {
    var object = {};
    expectedHeader.forEach(function(key, index) { object[key] = row[index]; });
    return object;
  });
}


function sccMeaningfulSheetRow_(row) {
  return (row || []).some(function(value) {
    return value !== '' && value !== null && value !== false;
  });
}


/** Writes complete new rows before clearing only surplus old rows. */
function sccWriteRows_(sheet, header, rows) {
  sccAssertHeader_(sheet, header);
  var oldRows = Math.max(0, sheet.getLastRow() - 1);
  if (rows.length) {
    var safeRows = rows.map(function(row) { return row.map(sccSheetInputValue_); });
    sheet.getRange(2, 1, safeRows.length, header.length).setValues(safeRows);
    SpreadsheetApp.flush();
  }
  if (oldRows > rows.length) sheet.getRange(2 + rows.length, 1, oldRows - rows.length, header.length).clearContent();
  SpreadsheetApp.flush();
}


function sccAssertHeader_(sheet, expected) {
  var actual = sheet.getRange(1, 1, 1, expected.length).getDisplayValues()[0];
  sccAssertHeaderValues_(actual, expected, sheet.getName());
}


function sccAssertHeaderValues_(actual, expected, sheetName) {
  for (var index = 0; index < expected.length; index += 1) {
    if (String(actual[index]).trim() !== expected[index]) {
      throw new Error('Unexpected header in ' + sheetName + '.');
    }
  }
}


function sccReadSystemMap_(spreadsheet) {
  var sheet = spreadsheet.getSheetByName('_System');
  if (!sheet || !sheet.getLastRow()) return {};
  var startRow = sccSystemStartRow_(sheet);
  if (sheet.getLastRow() < startRow) return {};
  var values = sheet.getRange(startRow, 1, sheet.getLastRow() - startRow + 1, 2).getValues();
  var map = {};
  values.forEach(function(row) { var key = String(row[0] || '').trim(); if (key) map[key] = row[1]; });
  return map;
}


function sccSetSystemValues_(spreadsheet, updates) {
  if (!updates || !Object.keys(updates).length) return;
  var sheet = spreadsheet.getSheetByName('_System');
  if (!sheet) { sheet = spreadsheet.insertSheet('_System'); sheet.getRange(1, 1, 1, 2).setValues([['key', 'value']]); }
  var startRow = sccSystemStartRow_(sheet);
  var values = sheet.getLastRow() >= startRow ? sheet.getRange(startRow, 1, sheet.getLastRow() - startRow + 1, 2).getValues() : [];
  var rowByKey = {};
  values.forEach(function(row, index) { if (row[0] !== '') rowByKey[String(row[0])] = index + startRow; });
  Object.keys(updates).forEach(function(key) {
    var safeValue = sccSheetInputValue_(updates[key]);
    if (rowByKey[key]) sheet.getRange(rowByKey[key], 2).setValue(safeValue); else sheet.appendRow([key, safeValue]);
  });
}


function sccSystemStartRow_(sheet) {
  if (sheet.getLastRow() < 1) return 2;
  var first = String(sheet.getRange(1, 1, 1, 1).getDisplayValues()[0][0] || '').trim().toLowerCase();
  return first === 'key' ? 2 : 1;
}


/** Protects generated strings from accidental formula interpretation. */
function sccSheetInputValue_(value) {
  if (typeof value !== 'string') return value;
  if (value.charAt(0) === '=' || value.charAt(0) === "'") return "'" + value;
  return value;
}


function sccObjectToRow_(object, header) {
  return header.map(function(key) { var value = object[key]; return value === undefined || value === null ? '' : value; });
}


function sccRowToObject_(row, header) {
  var object = {};
  header.forEach(function(key, index) { object[key] = row[index]; });
  return object;
}


function sccRowsByKey_(rows, key) {
  var result = {};
  rows.forEach(function(row) { result[String(row[key] || '')] = row; });
  return result;
}


function sccJsonResponse_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}


function sccApiValue_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') return isNaN(value.getTime()) ? '' : sccIso_(value);
  return value === null || value === undefined ? '' : value;
}


function sccDateKeyFromValue_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') return isNaN(value.getTime()) ? '' : Utilities.formatDate(value, SCC_LITE.TIMEZONE, 'yyyy-MM-dd');
  var text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}


function sccTodayKey_() { return Utilities.formatDate(new Date(), SCC_LITE.TIMEZONE, 'yyyy-MM-dd'); }


function sccAddDaysKey_(dateKey, days) {
  var parts = String(dateKey).split('-').map(Number);
  var date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(days), 17, 0, 0));
  return Utilities.formatDate(date, 'UTC', 'yyyy-MM-dd');
}


function sccDaySpan_(from, to) { return Math.floor((new Date(to + 'T12:00:00Z').getTime() - new Date(from + 'T12:00:00Z').getTime()) / 86400000); }


function sccIsDateKey_(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  var parts = String(value).split('-').map(Number);
  return sccValidCalendarDate_(sccDateAtNoon_(parts[0], parts[1], parts[2]), parts[0], parts[1], parts[2]);
}


function sccDateAtNoon_(year, month, day) { return new Date(Date.UTC(year, month - 1, day, 17, 0, 0)); }


function sccValidCalendarDate_(date, year, month, day) { return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day; }


function sccPeriodContains_(period, now) {
  if (!period || !period.start || !period.end) return false;
  return sccDateKeyFromValue_(period.start) <= sccDateKeyFromValue_(now) && sccDateKeyFromValue_(period.end) >= sccDateKeyFromValue_(now);
}


function sccPeriodExpired_(period, now) { return Boolean(period && period.end && sccDateKeyFromValue_(period.end) < sccDateKeyFromValue_(now)); }


function sccDayDistance_(earlier, later) { return Math.max(0, Math.floor((later.getTime() - earlier.getTime()) / 86400000)); }


function sccCurrentQuarter_(date) {
  var month = Number(Utilities.formatDate(date, SCC_LITE.TIMEZONE, 'M'));
  if (month >= 8 && month <= 10) return 1;
  if (month === 11 || month === 12 || month === 1) return 2;
  if (month === 2 || month === 3) return 3;
  return 4;
}


function sccNormalizeArray_(value) { if (Array.isArray(value)) return value; if (value === null || value === undefined) return []; return [value]; }


function sccTruthy_(value) {
  if (value === true || value === 1) return true;
  var text = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return ['true', '1', 'yes', 'y', 'enabled'].indexOf(text) !== -1;
}


function sccOAuthEncode_(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, function(character) { return '%' + character.charCodeAt(0).toString(16).toUpperCase(); });
}


function sccWithQuery_(url, key, value) {
  var encodedKey = encodeURIComponent(String(key));
  var encodedValue = encodeURIComponent(String(value));
  var pattern = new RegExp('([?&])' + encodedKey + '=[^&]*');
  if (pattern.test(url)) return String(url).replace(pattern, '$1' + encodedKey + '=' + encodedValue);
  return String(url) + (String(url).indexOf('?') === -1 ? '?' : '&') + encodedKey + '=' + encodedValue;
}


function sccResolveSchoologyUrl_(url, baseUrl) {
  var value = String(url || '').trim();
  if (value.indexOf('//') === 0) value = 'https:' + value;
  if (value.charAt(0) === '/') value = 'https://api.schoology.com' + value;
  if (!/^https?:\/\//i.test(value)) {
    var base = String(baseUrl || SCC_LITE.API_BASE + '/').replace(/[?#].*$/, '');
    value = value.charAt(0) === '?' ? base + value : base.replace(/\/[^/]*$/, '/') + value;
  }
  value = value.replace(/^http:\/\/api\.schoology\.com\//i, 'https://api.schoology.com/');
  if (!/^https:\/\/api\.schoology\.com\/v1(?:\/|\?|$)/i.test(value)) throw new Error('Unsafe Schoology redirect or pagination URL.');
  return value;
}


function sccHasRuntime_(startedAtMs, reserveMs) { return Date.now() - startedAtMs < SCC_LITE.MAX_RUNTIME_MS - reserveMs; }


function sccCopyObject_(object) { var copy = {}; Object.keys(object || {}).forEach(function(key) { copy[key] = object[key]; }); return copy; }


function sccIso_(date) { return Utilities.formatDate(date, 'UTC', "yyyy-MM-dd'T'HH:mm:ss'Z'"); }


function sccCapContent_(content) {
  var text = String(content || '');
  if (text.length <= SCC_LITE.MAX_CONTENT_CHARS) return text;
  var suffix = '\n\n[Content truncated at 49,000 characters.]';
  var truncated = text.slice(0, SCC_LITE.MAX_CONTENT_CHARS - suffix.length);
  if (/[\uD800-\uDBFF]$/.test(truncated)) truncated = truncated.slice(0, -1);
  return truncated + suffix;
}


function sccSanitizeError_(error) {
  var message = error && error.message ? error.message : String(error || 'Unknown error');
  return message.replace(/https?:\/\/\S+/gi, '[URL]').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, 180);
}


// Pure-function hooks for small local checks; no credentials or Sheet data.
var SCC_LITE_TEST_HOOKS = {
  buildContext: sccBuildContext_,
  extractGoogleUrls: sccExtractGoogleUrls_,
  normalizeGoogleUrl: sccNormalizeGoogleUrl_,
  parseAnchorDate: sccParseAnchorDate_,
  extractDatedUnits: sccExtractDatedUnits_,
  extractStructuralUnits: sccExtractStructuralUnits_,
  extractCalendarGridUnits: sccExtractCalendarGridUnits_,
  extractRowTableUnits: sccExtractRowTableUnits_,
  extractSpreadsheetUnits: sccExtractSpreadsheetUnits_,
  combineDatedUnits: sccCombineDatedUnits_,
  buildSectionSnapshot: sccBuildSectionSnapshot_,
  selectCurrentSourceRows: sccSelectCurrentSourceRows_,
  sourceContextRow: sccSourceContextRow_,
  sourceRef: sccSourceRef_,
  parseSourceRef: sccParseSourceRef_,
  buildSourceHealth: sccBuildSourceHealth_,
  readCachedHealthState: sccReadCachedHealthState_,
  combineCachedHealthState: sccCombineCachedHealthState_,
  replaceHealthStateRow: sccReplaceHealthStateRow_,
  mergeManualDoneRows: sccMergeManualDoneRows_,
  selectManualDoneRows: sccSelectManualDoneRows_,
  upsertManualDone: sccUpsertManualDone_,
  setManualNote: sccSetManualNote_,
  cleanManualNote: sccCleanManualNote_,
  manualNoteContains: sccManualNoteContains_,
  readObjects: sccReadObjects_,
  meaningfulSheetRow: sccMeaningfulSheetRow_,
  optionalManualValue: sccOptionalManualValue_,
  isGoogleAccessDenied: sccIsGoogleAccessDenied_,
  classifyGoogleAccess: sccClassifyGoogleAccess_,
  resolveGoogleAccess: sccResolveGoogleAccess_,
  dedupeCandidates: sccDedupeCandidates_,
  selectSource: sccSelectSource_,
  sheetInputValue: sccSheetInputValue_,
  cacheKey: sccCacheKey_,
  capContent: sccCapContent_,
  normalizeLmsTitle: sccLmsNormalizeTitle_,
  normalizeIcsTitle: sccLmsNormalizeIcsTitle_,
  matchIcsTitle: sccLmsIcsTitleMatch_,
  scopeIcsEvent: sccLmsScopeIcsEvent_,
  hashLmsKey: sccLmsHash_,
  bodySha256Hex: sccApiBodySha256Hex_,
  canonicalApiRequest: sccCanonicalApiRequest_,
  hmacBase64: sccHmacBase64_,
  constantTimeEqual: sccConstantTimeEqual_,
  submitQuickCapture: submitQuickCapture,
  mutationResponse: sccMutationResponse_,
  sqliteManualPropertyKey: sccSqliteManualPropertyKey_,
  applySqliteManualState: sccApplySqliteManualState_,
  applySqliteCoursePlanState: sccApplySqliteCoursePlanState_,
  buildConsistentSqliteSnapshot: sccBuildConsistentSqliteSnapshot_,
  sqliteOperationalSystemState: sccSqliteOperationalSystemState_,
  sqliteJsonSafe: sccSqliteJsonSafe_,
  verifyApiRequest: sccVerifyApiRequest_,
  matchIcsWork: sccLmsMatchIcsWork_,
  chooseLmsDue: sccLmsChooseDue_,
  ensureLmsWorkbook: sccEnsureLmsWorkbook_,
  importCoursePlan: sccImportCoursePlan_,
  setWorkStatus: sccLmsSetWorkStatus_,
  resolveBlackboardDueConflict: sccLmsResolveBlackboardDueConflict_,
  syncIcs: sccSyncIcs_,
  readLmsStatus: sccReadLmsStatus_,
  buildCollegeContext: sccBuildCollegeContext_,
  checkIntegrity: sccCheckIntegrity_
};


/* -------------------------------------------------------------------------- */
/* Additive college LMS model.  These functions intentionally live beside the
 * legacy source/cache code: the old tabs and ManualDone contract remain
 * untouched, while the new tabs provide stable work identity and evidence. */

function sccEnsureLmsWorkbook_(spreadsheet) {
  ['LmsCourses', 'CourseSources', 'WorkItems', 'WorkEvidence', 'ManualState', 'Reconciliation', 'LmsDataModel'].forEach(function(name) {
    var sheet = spreadsheet.getSheetByName(name);
    if (!sheet) sheet = spreadsheet.insertSheet(name);
    var header = SCC_LITE.HEADERS[name];
    if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, header.length).setValues([header]);
    else sccEnsureLmsHeader_(sheet, header);
  });
}


function sccEnsureLmsHeader_(sheet, expected) {
  var existingWidth = Math.max(1, sheet.getLastColumn());
  var existing = sheet.getRange(1, 1, 1, existingWidth).getValues()[0];
  while (existing.length && String(existing[existing.length - 1] || '') === '') existing.pop();
  if (existing.length > expected.length) throw new Error('Unexpected extra columns in ' + sheet.getName() + '.');
  existing.forEach(function(value, index) {
    if (String(value || '') !== String(expected[index] || '')) {
      throw new Error('Unexpected header in ' + sheet.getName() + ' at column ' + (index + 1) + '.');
    }
  });
  if (existing.length < expected.length) {
    sheet.getRange(1, existing.length + 1, 1, expected.length - existing.length)
      .setValues([expected.slice(existing.length)]);
  }
  sccAssertHeader_(sheet, expected);
}


function sccLmsTable_(spreadsheet, name) {
  var header = SCC_LITE.HEADERS[name];
  if (!header) throw new Error('Unknown LMS table: ' + name + '.');
  var sheet = spreadsheet.getSheetByName(name);
  if (!sheet) throw new Error('Missing LMS sheet: ' + name + '.');
  var lastRow = sheet.getLastRow();
  var values = sheet.getRange(1, 1, Math.max(1, lastRow), header.length).getValues();
  sccAssertHeaderValues_(values[0], header, name);
  var rows = [];
  if (lastRow >= 2) values.slice(1).forEach(function(valuesRow, index) {
    if (!sccLmsMeaningfulRow_(valuesRow)) return;
    rows.push({rowNumber: index + 2, data: sccRowToObject_(valuesRow, header)});
  });
  return {name: name, sheet: sheet, header: header, rows: rows};
}


function sccLmsMeaningfulRow_(row) {
  return (row || []).some(function(value) {
    return value !== '' && value !== null && value !== undefined;
  });
}


function sccLmsData_(table) { return table.rows.map(function(row) { return row.data; }); }


function sccLmsSetRow_(table, rowNumber, data) {
  table.sheet.getRange(rowNumber, 1, 1, table.header.length)
    .setValues([sccObjectToRow_(data, table.header).map(sccSheetInputValue_)]);
}


function sccLmsAppendRow_(table, data) {
  var rowNumber = Math.max(2, table.sheet.getLastRow() + 1);
  table.sheet.getRange(rowNumber, 1, 1, table.header.length)
    .setValues([sccObjectToRow_(data, table.header).map(sccSheetInputValue_)]);
  table.rows.push({rowNumber: rowNumber, data: data});
  return rowNumber;
}


function sccLmsNow_() { return sccIso_(new Date()); }


function sccLmsText_(value, field, maxLength, required) {
  var text = String(value === null || value === undefined ? '' : value)
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !text) throw new Error(field + ' is required.');
  if (text.length > maxLength) throw new Error(field + ' is too long.');
  return text;
}


function sccLmsSafeSourceText_(value, maxLength) {
  var text = sccLmsText_(value, 'source_text', maxLength || 4000, false);
  return text.replace(/https?:\/\/\S+/gi, '[URL redacted]');
}


function sccLmsValidDateKey_(value) {
  var text = String(value || '').trim();
  return sccIsDateKey_(text) ? text : '';
}


function sccLmsNormalizeDateTime_(value, field, allowBlank) {
  if (value === null || value === undefined || String(value).trim() === '') {
    if (allowBlank) return '';
    throw new Error(field + ' is required.');
  }
  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) throw new Error(field + ' is invalid.');
    return sccIso_(value);
  }
  var text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    if (!sccIsDateKey_(text)) throw new Error(field + ' is invalid.');
    return text;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    throw new Error(field + ' must be an ISO date or date-time.');
  }
  var date = new Date(text);
  if (isNaN(date.getTime())) throw new Error(field + ' is invalid.');
  return date.toISOString();
}


function sccLmsDateKey_(value) {
  var text = sccLmsNormalizeDateTime_(value, 'date', true);
  return text ? text.slice(0, 10) : '';
}


function sccLmsNormalizeTitle_(value) {
  var text = String(value || '').toLowerCase();
  try { text = text.normalize('NFKC'); } catch (ignored) {}
  return text.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}


function sccLmsNormalizeIcsTitle_(value) {
  var text = String(value || '').toLowerCase();
  try { text = text.normalize('NFKC'); } catch (ignored) {}
  text = text.replace(/\([^)]*\)/g, ' ');
  text = text.replace(/\bchapters?\b/g, ' chapter ');
  text = text.replace(/\bch(?=\d|\s|#)/g, ' chapter ');
  text = text.replace(/\blaboratory\s+activity\b/g, ' lab activity ');
  text = text.replace(/\bla(?=\d|\s|#)/g, ' lab activity ');
  text = text.replace(/\bdiscussion\s+board\b/g, ' discussion board ');
  text = text.replace(/\bdb(?=\d|\s|#)/g, ' discussion board ');
  text = text.replace(/\bextra\s+credit\s+quiz\b/g, ' extra credit ');
  text = text.replace(/\bofficial\b/g, ' ');
  return text.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}


function sccLmsIcsTitleMatch_(eventTitle, workTitle) {
  var eventNormalized = sccLmsNormalizeIcsTitle_(eventTitle);
  var workNormalized = sccLmsNormalizeIcsTitle_(workTitle);
  if (!eventNormalized || !workNormalized) return null;
  if (eventNormalized === workNormalized) return {kind: 'NORMALIZED_TITLE', score: 100};
  var discussion = /^discussion board (\d+)$/.exec(eventNormalized);
  if (discussion && new RegExp('^discussion board ' + discussion[1] + ' .+').test(workNormalized)) {
    return {kind: 'DISCUSSION_BOARD_NUMBER', score: 90};
  }
  var exam = /^(exam \d+|final exam)$/.exec(eventNormalized);
  if (exam && /\bofficial\b/i.test(String(eventTitle || ''))) {
    var workExam = workNormalized.replace(/^cumulative /, '');
    var examPattern = exam[1] === 'final exam'
      ? /^final exam chapter \d+(?: \d+)?$/
      : /^exam \d+ chapter \d+(?: \d+)?$/;
    if (examPattern.test(workExam)) return {kind: 'OFFICIAL_EXAM', score: 90};
  }
  return null;
}


function sccLmsIcsAllowsConflictDrift_(eventTitle) {
  // The live PSY feed has two uniquely titled MM claims whose dates differ from the PDF;
  // retain that narrow exception so the existing conflict reconciliation can surface it.
  return /^mm \d+\b/.test(sccLmsNormalizeIcsTitle_(eventTitle));
}


function sccLmsIcsCandidates_(works, event) {
  var eventDate = sccLmsDateKey_(event.due_at);
  if (!eventDate) return [];
  return (works || []).filter(function(work) {
    return String(work.course_id) === String(event.course_id || work.course_id) && String(work.canonical_status || '').toUpperCase() !== 'ARCHIVED';
  }).map(function(work) {
    var titleMatch = sccLmsIcsTitleMatch_(event.title, work.title);
    if (!titleMatch) return null;
    var workDate = sccLmsDateKey_(work.due_at);
    if (!workDate) return null;
    var dateDrift = Math.abs(sccDaySpan_(workDate, eventDate));
    if (titleMatch.kind !== 'NORMALIZED_TITLE' && dateDrift > 1) return null;
    if (titleMatch.kind === 'NORMALIZED_TITLE' && dateDrift > 1 && !sccLmsIcsAllowsConflictDrift_(event.title)) return null;
    if (dateDrift > SCC_LITE.LMS_ICS_MAX_CONFLICT_DRIFT_DAYS) return null;
    return {
      work: work,
      score: titleMatch.score + (dateDrift === 0 ? 20 : (dateDrift === 1 ? 10 : 0)),
      title_match: titleMatch.kind,
      date_drift_days: dateDrift
    };
  }).filter(function(candidate) { return candidate !== null; }).sort(function(left, right) {
    return right.score - left.score || String(left.work.work_id).localeCompare(String(right.work.work_id));
  });
}


function sccLmsIcsCourseIdentity_(course, event) {
  var hints = Array.isArray(event.course_hints) ? event.course_hints : [];
  if (!hints.length) return null;
  var targetValues = [course.course_id, course.course_code, course.course_name].map(function(value) {
    return sccLmsNormalizeTitle_(value);
  }).filter(function(value) { return value; });
  var targetCompacts = targetValues.map(function(value) { return value.replace(/\s+/g, ''); });
  var explicitTarget = false;
  var explicitOther = false;
  hints.forEach(function(hint) {
    var raw = String(hint || '');
    var normalized = sccLmsNormalizeTitle_(raw);
    var compact = normalized.replace(/\s+/g, '');
    var isTarget = targetValues.some(function(value) { return normalized.indexOf(value) !== -1; }) || targetCompacts.some(function(value) { return compact.indexOf(value) !== -1; });
    if (isTarget) explicitTarget = true;
    else if (/\b[A-Z]{2,6}\s*-?\s*\d{3,5}\b/i.test(raw) || /^(?:x-)?(?:blackboard-)?course(?:[-_](?:id|code|name))?\s*=/i.test(raw)) explicitOther = true;
  });
  if (explicitTarget && explicitOther) return false;
  if (explicitTarget) return true;
  return explicitOther ? false : null;
}


function sccLmsScopeIcsEvent_(course, works, event) {
  var identity = sccLmsIcsCourseIdentity_(course, event);
  var match = sccLmsMatchIcsWork_(works, event);
  if (identity === false) return {in_scope: false, reason: 'EXPLICIT_OTHER_COURSE', match: match};
  if (identity === true) return {in_scope: true, reason: 'EXPLICIT_COURSE', match: match};
  if (match.candidates.length) return {in_scope: true, reason: 'CANONICAL_TITLE_DATE', match: match};
  return {in_scope: false, reason: 'NO_CONSERVATIVE_COURSE_MATCH', match: match};
}


function sccLmsHash_(value) {
  var text = String(value || ''), hash = 2166136261;
  for (var index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = (hash * 16777619) >>> 0;
  }
  return ('00000000' + hash.toString(16)).slice(-8);
}


function sccLmsAssessmentSurfaces_(workType, assessmentDate, today) {
  var type = String(workType || '').toUpperCase();
  var threshold = type === 'QUIZ' || type === 'TEST' ? 14 :
    ['MIDTERM', 'EXAM', 'FINAL_EXAM'].indexOf(type) !== -1 ? 30 : -1;
  if (threshold < 0 || !sccIsDateKey_(String(assessmentDate || '')) ||
      !sccIsDateKey_(String(today || ''))) return false;
  var distance = Math.round((Date.parse(assessmentDate + 'T00:00:00Z') -
    Date.parse(today + 'T00:00:00Z')) / 86400000);
  return distance >= 0 && distance <= threshold;
}


function sccLmsRequiredEnum_(value, field, allowed) {
  var normalized = String(value || '').trim().toUpperCase();
  if (allowed.indexOf(normalized) === -1) throw new Error(field + ' has an unsupported value.');
  return normalized;
}


function sccLmsOptionalEnum_(value, field, allowed) {
  if (value === null || value === undefined || String(value).trim() === '') return '';
  return sccLmsRequiredEnum_(value, field, allowed);
}


function sccLmsValidateCourse_(course) {
  if (!course || typeof course !== 'object' || Array.isArray(course)) throw new Error('course must be an object.');
  var result = {
    course_id: sccLmsText_(course.course_id, 'course.course_id', 180, true),
    institution: sccLmsText_(course.institution, 'course.institution', 240, true),
    course_code: sccLmsText_(course.course_code, 'course.course_code', 120, true),
    course_name: sccLmsText_(course.course_name, 'course.course_name', 240, true),
    term: sccLmsText_(course.term, 'course.term', 80, true),
    lms: sccLmsText_(course.lms, 'course.lms', 100, true),
    lms_course_id: sccLmsText_(course.lms_course_id, 'course.lms_course_id', 180, false),
    timezone: sccLmsText_(course.timezone || SCC_LITE.TIMEZONE, 'course.timezone', 80, true),
    active: course.active === undefined ? true : Boolean(course.active),
    notes: course.notes === undefined ? undefined : sccLmsSafeSourceText_(course.notes, 1200)
  };
  if (!/^[A-Za-z0-9:_-]+$/.test(result.course_id)) throw new Error('course.course_id has an unsafe format.');
  if (course.notes === undefined) delete result.notes;
  return result;
}


function sccLmsValidateSource_(source, courseId, now) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('source must be an object.');
  var sourceId = sccLmsText_(source.source_id, 'source.source_id', 240, true);
  if (sourceId.indexOf('src:' + courseId + ':') !== 0) throw new Error('source.source_id must belong to course_id.');
  var sourceType = sccLmsRequiredEnum_(source.source_type, 'source.source_type', ['COURSE_PLAN_PDF', 'BLACKBOARD_ICS', 'BLACKBOARD_REST']);
  if (sourceType !== 'COURSE_PLAN_PDF') throw new Error('import_course_plan requires COURSE_PLAN_PDF.');
  var rawUrl = String(source.source_url || '').trim();
  if (rawUrl) throw new Error('Raw source URLs are not accepted in the LMS workbook.');
  var sourceLocator = sccLmsSafeSourceText_(source.source_locator, 500);
  if (/https?:\/\//i.test(sourceLocator)) throw new Error('source.source_locator must not contain a URL.');
  var result = {
    source_id: sourceId,
    course_id: courseId,
    source_type: sourceType,
    source_name: sccLmsText_(source.source_name, 'source.source_name', 300, true),
    source_url: '',
    source_locator: sourceLocator,
    refresh_mode: sccLmsText_(source.refresh_mode || 'ONCE', 'source.refresh_mode', 40, true),
    imported_at: sccLmsNormalizeDateTime_(source.imported_at || now, 'source.imported_at', false),
    last_checked_at: sccLmsNormalizeDateTime_(source.last_checked_at || now, 'source.last_checked_at', false),
    active: source.active === undefined ? true : Boolean(source.active),
    notes: source.notes === undefined ? undefined : sccLmsSafeSourceText_(source.notes, 1200),
    logical_source_key: sccLmsText_(source.logical_source_key, 'source.logical_source_key', 240, false),
    source_version: sccLmsText_(source.source_version || source.version, 'source.source_version', 120, false),
    source_revision: sccLmsText_(source.source_revision || source.revision, 'source.source_revision', 120, false)
  };
  if (source.notes === undefined) delete result.notes;
  return result;
}


function sccLmsValidatePlanItems_(items) {
  if (!Array.isArray(items) || !items.length || items.length > SCC_LITE.LMS_MAX_ITEMS) throw new Error('items must contain 1 to ' + SCC_LITE.LMS_MAX_ITEMS + ' records.');
  var seen = {};
  return items.map(function(item, index) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('items[' + index + '] must be an object.');
    var sourceItemId = sccLmsText_(item.source_item_key || item.source_item_id, 'items[' + index + '].source_item_key', 200, true);
    if (seen[sourceItemId]) throw new Error('Duplicate source_item_key: ' + sourceItemId + '.');
    seen[sourceItemId] = true;
    var dueAt = sccLmsNormalizeDateTime_(item.due_at, 'items[' + index + '].due_at', true);
    var lateUntil = sccLmsNormalizeDateTime_(item.late_until, 'items[' + index + '].late_until', true);
    var assessmentDate = String(item.assessment_date || '').trim();
    if (assessmentDate && (!sccIsDateKey_(assessmentDate) ||
        new Date(assessmentDate + 'T00:00:00Z').toISOString().slice(0, 10) !== assessmentDate)) {
      throw new Error('items[' + index + '].assessment_date must be a real YYYY-MM-DD date.');
    }
    var availableFrom = sccLmsNormalizeDateTime_(item.available_from, 'items[' + index + '].available_from', true);
    var availableUntil = sccLmsNormalizeDateTime_(item.available_until, 'items[' + index + '].available_until', true);
    if (availableFrom && availableUntil && Date.parse(availableFrom) > Date.parse(availableUntil)) {
      throw new Error('items[' + index + '] availability window is reversed.');
    }
    if (dueAt && lateUntil && sccLmsDateKey_(lateUntil) < sccLmsDateKey_(dueAt)) throw new Error('items[' + index + '].late_until precedes due_at.');
    return {
      source_item_id: sourceItemId,
      title: sccLmsText_(item.title, 'items[' + index + '].title', 500, true),
      work_type: sccLmsRequiredEnum_(item.work_type || 'ASSIGNMENT', 'items[' + index + '].work_type', ['ASSIGNMENT', 'READING', 'LAB', 'DISCUSSION', 'QUIZ', 'TEST', 'MIDTERM', 'EXAM', 'FINAL_EXAM', 'REFLECTION', 'SUPPORT', 'OPTIONAL', 'CATCH_UP', 'OTHER']),
      requirement: sccLmsRequiredEnum_(item.requirement || 'REQUIRED', 'items[' + index + '].requirement', ['REQUIRED', 'OPTIONAL', 'CONDITIONAL', 'CATCH_UP']),
      due_mode: sccLmsRequiredEnum_(item.due_mode || (dueAt ? 'DUE' : 'NONE'), 'items[' + index + '].due_mode', ['DUE', 'WINDOW', 'NONE']),
      due_at: dueAt,
      late_until: lateUntil,
      assessment_date: assessmentDate,
      available_from: availableFrom,
      available_until: availableUntil,
      source_locator: sccLmsSafeSourceText_(item.source_locator || item.source_anchor, 500),
      source_text: sccLmsSafeSourceText_(item.source_text, 4000),
      notes: sccLmsSafeSourceText_(item.notes, 1200)
    };
  });
}


function sccLmsValidateIcsEvent_(event, index) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('events[' + index + '] must be an object.');
  var courseHints = event.course_hints === undefined ? [] : event.course_hints;
  if (!Array.isArray(courseHints) || courseHints.length > 10) throw new Error('events[' + index + '].course_hints is invalid.');
  return {
    source_item_id: sccLmsText_(event.uid, 'events[' + index + '].uid', 500, true),
    title: sccLmsText_(event.title, 'events[' + index + '].title', 500, true),
    due_at: sccLmsNormalizeDateTime_(event.due_at, 'events[' + index + '].due_at', false),
    end_at: sccLmsNormalizeDateTime_(event.end_at, 'events[' + index + '].end_at', true),
    description: sccLmsSafeSourceText_(event.description, 4000),
    location: sccLmsSafeSourceText_(event.location, 240),
    source_anchor: sccLmsSafeSourceText_(event.source_anchor, 800),
    uid_family: sccLmsText_(event.uid_family || 'OTHER', 'events[' + index + '].uid_family', 40, true),
    all_day: Boolean(event.all_day),
    course_hints: courseHints.map(function(hint, hintIndex) {
      return sccLmsSafeSourceText_(sccLmsText_(hint, 'events[' + index + '].course_hints[' + hintIndex + ']', 240, false), 240);
    }).filter(function(hint) { return hint; })
  };
}


function sccLmsRowsById_(table, field) {
  var index = {};
  table.rows.forEach(function(row) {
    var value = String(row.data[field] || '');
    if (value) {
      if (!index[value]) index[value] = [];
      index[value].push(row);
    }
  });
  return index;
}


function sccLmsFindRow_(index, key) {
  var rows = index[String(key || '')] || [];
  return rows.length ? rows[rows.length - 1] : null;
}


function sccLmsNewWorkId_(used, seed) {
  var base = 'work:' + sccLmsHash_(seed) + ':' + String(Utilities.getUuid());
  var candidate = base, suffix = 1;
  while (used[candidate]) { candidate = base + ':' + suffix; suffix += 1; }
  used[candidate] = true;
  return candidate;
}


function sccLmsNewEvidenceId_(sourceId, sourceItemId) {
  return 'evidence:' + sccLmsHash_(String(sourceId) + '\n' + String(sourceItemId));
}


function sccLmsIssueId_(courseId, workId, sourceId, sourceItemId, issueType) {
  return 'issue:' + sccLmsHash_([courseId, workId, sourceId, sourceItemId, issueType].join('\n'));
}


function sccLmsSourceRank_(sourceType) {
  return {BLACKBOARD_ICS: 3, COURSE_PLAN_PDF: 2, BLACKBOARD_REST: 1}[String(sourceType || '').toUpperCase()] || 0;
}


function sccLmsSourceTypesById_(sourceTable) {
  var result = {};
  sourceTable.rows.forEach(function(row) { result[String(row.data.source_id)] = String(row.data.source_type || '').toUpperCase(); });
  return result;
}


function sccLmsCourseMap_(courseTable) {
  var result = {};
  courseTable.rows.forEach(function(row) { result[String(row.data.course_id)] = row.data; });
  return result;
}


function sccLmsManualMap_(manualTable) {
  var result = {};
  manualTable.rows.forEach(function(row) { result[String(row.data.work_id)] = row.data; });
  return result;
}


function sccLmsEvidenceForWork_(evidenceRows, workId) {
  return evidenceRows.filter(function(row) {
    return String(row.data.work_id || '') === String(workId || '') && sccTruthy_(row.data.active);
  });
}


function sccLmsSourceById_(sourceRows, sourceId) {
  var found = null;
  sourceRows.forEach(function(row) {
    var data = row && row.data ? row.data : row;
    if (String(data.source_id) === String(sourceId)) found = data;
  });
  return found;
}


function sccLmsHasActiveEvidence_(evidenceRows, workId) {
  return sccLmsEvidenceForWork_(evidenceRows, workId).length > 0;
}


function sccLmsWorkChanged_(before, after) {
  return JSON.stringify(sccObjectToRow_(before || {}, SCC_LITE.HEADERS.WorkItems)) !== JSON.stringify(sccObjectToRow_(after || {}, SCC_LITE.HEADERS.WorkItems));
}


function sccLmsEvidenceChanged_(before, after) {
  return JSON.stringify(sccObjectToRow_(before || {}, SCC_LITE.HEADERS.WorkEvidence)) !== JSON.stringify(sccObjectToRow_(after || {}, SCC_LITE.HEADERS.WorkEvidence));
}


function sccLmsUpsertIssue_(issueTable, issue) {
  var existing = sccLmsFindRow_(sccLmsRowsById_(issueTable, 'issue_id'), issue.issue_id);
  if (existing) {
    var next = Object.assign({}, existing.data, issue, {created_at: existing.data.created_at || issue.created_at || sccLmsNow_()});
    if (JSON.stringify(sccObjectToRow_(existing.data, SCC_LITE.HEADERS.Reconciliation)) === JSON.stringify(sccObjectToRow_(next, SCC_LITE.HEADERS.Reconciliation))) return {row: existing, changed: false};
    sccLmsSetRow_(issueTable, existing.rowNumber, next);
    existing.data = next;
    return {row: existing, changed: true};
  }
  if (!issue.created_at) issue.created_at = sccLmsNow_();
  var rowNumber = sccLmsAppendRow_(issueTable, issue);
  return {row: {rowNumber: rowNumber, data: issue}, changed: true};
}


function sccLmsUpsertSource_(sourceTable, source) {
  var existing = sccLmsFindRow_(sccLmsRowsById_(sourceTable, 'source_id'), source.source_id);
  if (existing) {
    var prior = existing.data;
    var next = Object.assign({}, prior, source);
    if (!source.imported_at) next.imported_at = prior.imported_at || source.imported_at;
    if (!source.last_checked_at) next.last_checked_at = prior.last_checked_at || '';
    sccLmsSetRow_(sourceTable, existing.rowNumber, next);
    existing.data = next;
    return existing;
  }
  var rowNumber = sccLmsAppendRow_(sourceTable, source);
  return {rowNumber: rowNumber, data: source};
}


function sccLmsUpsertCourse_(courseTable, course, now) {
  var existing = sccLmsFindRow_(sccLmsRowsById_(courseTable, 'course_id'), course.course_id);
  if (existing) {
    var prior = existing.data;
    var next = Object.assign({}, prior, course, {
      created_at: prior.created_at || now,
      updated_at: now
    });
    sccLmsSetRow_(courseTable, existing.rowNumber, next);
    existing.data = next;
    return existing;
  }
  var created = Object.assign({}, course, {created_at: now, updated_at: now});
  var rowNumber = sccLmsAppendRow_(courseTable, created);
  return {rowNumber: rowNumber, data: created};
}


function sccLmsIssue_(courseId, workId, sourceId, sourceItemId, issueType, severity, details) {
  return {
    issue_id: sccLmsIssueId_(courseId, workId, sourceId, sourceItemId, issueType),
    course_id: courseId,
    work_id: workId || '',
    source_id: sourceId || '',
    source_item_id: sourceItemId || '',
    issue_type: issueType,
    severity: severity,
    details: sccLmsSafeSourceText_(details, 1200),
    status: 'OPEN',
    created_at: sccLmsNow_(),
    resolved_at: ''
  };
}


function sccLmsResolveIssue_(issueTable, courseId, workId, sourceId, sourceItemId, issueType) {
  var id = sccLmsIssueId_(courseId, workId, sourceId, sourceItemId, issueType);
  var row = sccLmsFindRow_(sccLmsRowsById_(issueTable, 'issue_id'), id);
  if (!row || String(row.data.status || '').toUpperCase() === 'RESOLVED') return false;
  var next = Object.assign({}, row.data, {status: 'RESOLVED', resolved_at: sccLmsNow_()});
  sccLmsSetRow_(issueTable, row.rowNumber, next);
  row.data = next;
  return true;
}


function sccLmsResolveIcsIssue_(issueTable, courseId, workId, sourceId, sourceItemId, issueType) {
  var changed = sccLmsResolveIssue_(issueTable, courseId, workId, sourceId, sourceItemId, issueType);
  // Older unlinked ICS records were keyed before a canonical work_id existed.
  // Resolve that historical key as soon as the same event is linked.
  if (workId) changed = sccLmsResolveIssue_(issueTable, courseId, '', sourceId, sourceItemId, issueType) || changed;
  return changed;
}


function sccLmsDueConflictState_(evidenceRows, workId, sourceRows) {
  var claims = sccLmsEvidenceForWork_(evidenceRows, workId).filter(function(row) {
    return row.data.observed_due_at;
  }).map(function(row) {
    var source = sccLmsSourceById_(sourceRows || [], row.data.source_id);
    return {
      source_id: String(row.data.source_id || ''),
      source_type: String(source && source.source_type || 'SOURCE').toUpperCase(),
      due_at: sccLmsNormalizeDateTime_(row.data.observed_due_at, 'observed_due_at', false)
    };
  }).sort(function(left, right) {
    return left.source_type.localeCompare(right.source_type) || left.source_id.localeCompare(right.source_id) || left.due_at.localeCompare(right.due_at);
  });
  var dates = {};
  claims.forEach(function(claim) { dates[sccLmsDateKey_(claim.due_at)] = true; });
  return {
    claims: claims,
    conflicting: Object.keys(dates).length > 1,
    fingerprint: claims.length ? sccLmsHash_(claims.map(function(claim) {
      return [claim.source_type, claim.source_id, claim.due_at].join('|');
    }).join('\n')) : ''
  };
}


function sccLmsDueResolutionMarker_(fingerprint) {
  return '[SCC_DUE_RESOLUTION:' + String(fingerprint || '') + ']';
}


function sccLmsResolvedDueConflictMatches_(issueTable, courseId, workId, fingerprint) {
  var issueId = sccLmsIssueId_(courseId, workId, '', '', 'CONFLICTING_DUE_DATE');
  var row = sccLmsFindRow_(sccLmsRowsById_(issueTable, 'issue_id'), issueId);
  return Boolean(row && String(row.data.status || '').toUpperCase() === 'RESOLVED' &&
    String(row.data.details || '').indexOf(sccLmsDueResolutionMarker_(fingerprint)) !== -1);
}


function sccLmsRecordWorkConflict_(issueTable, courseId, workId, evidenceRows, sourceRows) {
  var state = sccLmsDueConflictState_(evidenceRows, workId, sourceRows);
  if (!state.conflicting) return {changed: sccLmsResolveIssue_(issueTable, courseId, workId, '', '', 'CONFLICTING_DUE_DATE')};
  if (sccLmsResolvedDueConflictMatches_(issueTable, courseId, workId, state.fingerprint)) return {changed: false};
  var claims = state.claims.map(function(claim) { return claim.source_type + ' claims ' + claim.due_at; });
  return sccLmsUpsertIssue_(issueTable, sccLmsIssue_(courseId, workId, '', '', 'CONFLICTING_DUE_DATE', 'WARN', 'Active evidence contains conflicting due dates: ' + claims.join('; ')));
}


function sccLmsChoosePrimarySource_(sourceRows, evidenceRows, courseId) {
  var candidate = null;
  evidenceRows.forEach(function(row) {
    if (!sccTruthy_(row.data.active) || String(row.data.course_id) !== String(courseId)) return;
    var source = sccLmsSourceById_(sourceRows, row.data.source_id);
    if (!source || !sccTruthy_(source.active)) return;
    var rank = sccLmsSourceRank_(source.source_type);
    if (!candidate || rank > candidate.rank || (rank === candidate.rank && String(row.data.observed_at) > String(candidate.observed_at))) {
      candidate = {source_id: String(source.source_id), rank: rank, observed_at: String(row.data.observed_at || '')};
    }
  });
  return candidate ? candidate.source_id : '';
}


function sccLmsMatchIcsWork_(works, event) {
  var candidates = sccLmsIcsCandidates_(works, event);
  if (!candidates.length) return {work: null, score: 0, ambiguous: false, candidates: []};
  var top = candidates[0];
  var second = candidates[1];
  var ambiguous = Boolean(second && top.score - second.score < 15);
  if (top.score < 100 || ambiguous) return {work: null, score: top.score, ambiguous: ambiguous, candidates: candidates.slice(0, 5)};
  return {work: top.work, score: top.score, ambiguous: false, candidates: candidates.slice(0, 5)};
}


function sccLmsChooseDue_(work, evidenceRows, manualState, sourceRows) {
  if (manualState && String(manualState.due_override_at || '').trim()) {
    return {due_at: String(manualState.due_override_at), due_source: 'MANUAL_STATE', has_conflict: false, evidence: []};
  }
  var active = (evidenceRows || []).filter(function(row) { return sccTruthy_(row.data.active); }).map(function(row) {
    var source = sccLmsSourceById_(sourceRows || [], row.data.source_id);
    return {row: row.data, source: source, rank: sccLmsSourceRank_(source && source.source_type)};
  }).filter(function(entry) { return entry.source && sccTruthy_(entry.source.active) && entry.row.observed_due_at; }).sort(function(left, right) {
    return right.rank - left.rank || String(right.row.observed_at || '').localeCompare(String(left.row.observed_at || ''));
  });
  var hasConflict = false;
  var keys = {};
  active.forEach(function(entry) { keys[sccLmsDateKey_(entry.row.observed_due_at)] = true; });
  hasConflict = Object.keys(keys).length > 1;
  if (active.length) return {due_at: String(active[0].row.observed_due_at), due_source: String(active[0].source && active[0].source.source_type || 'SOURCE'), has_conflict: hasConflict, evidence: active};
  return {due_at: String(work.due_at || ''), due_source: work.due_at ? 'WORK_ITEM' : '', has_conflict: false, evidence: []};
}


function sccLmsCourseFromRequest_(courseTable, course, now) {
  var existing = sccLmsFindRow_(sccLmsRowsById_(courseTable, 'course_id'), course.course_id);
  if (existing) {
    ['institution', 'course_code', 'course_name', 'term', 'lms', 'timezone'].forEach(function(key) {
      if (String(existing.data[key] || '') !== String(course[key] || '')) throw new Error('course.' + key + ' does not match the existing canonical course.');
    });
  }
  return sccLmsUpsertCourse_(courseTable, course, now);
}


function sccImportCoursePlan_(spreadsheet, request) {
  var startedAtMs = Date.now();
  var now = sccLmsNow_();
  var course = sccLmsValidateCourse_(request.course);
  var source = sccLmsValidateSource_(request.source, course.course_id, now);
  var items = sccLmsValidatePlanItems_(request.items);
  var courseTable = sccLmsTable_(spreadsheet, 'LmsCourses');
  var sourceTable = sccLmsTable_(spreadsheet, 'CourseSources');
  var workTable = sccLmsTable_(spreadsheet, 'WorkItems');
  var evidenceTable = sccLmsTable_(spreadsheet, 'WorkEvidence');
  var manualTable = sccLmsTable_(spreadsheet, 'ManualState');
  var issueTable = sccLmsTable_(spreadsheet, 'Reconciliation');
  sccLmsCourseFromRequest_(courseTable, course, now);
  sccLmsUpsertSource_(sourceTable, source);
  var workById = sccLmsRowsById_(workTable, 'work_id');
  var evidenceById = sccLmsRowsById_(evidenceTable, 'evidence_id');
  var evidenceBySourceItem = {};
  evidenceTable.rows.forEach(function(row) {
    var key = String(row.data.source_id) + '|' + String(row.data.source_item_id);
    if (!evidenceBySourceItem[key]) evidenceBySourceItem[key] = row;
  });
  var manualByWork = sccLmsManualMap_(manualTable);
  var usedWorkIds = {};
  workTable.rows.forEach(function(row) { usedWorkIds[String(row.data.work_id)] = true; });
  var allWorkData = sccLmsData_(workTable);
  var claimedWorkIds = {};
  var incomingKeys = {};
  var workIds = [];
  var createdWorkCount = 0;
  var updatedWorkCount = 0;
  var evidenceCount = 0;
  var changed = false;
  items.forEach(function(item) {
    incomingKeys[item.source_item_id] = true;
    var evidenceId = sccLmsNewEvidenceId_(source.source_id, item.source_item_id);
    var evidenceRow = sccLmsFindRow_(evidenceById, evidenceId) || evidenceBySourceItem[source.source_id + '|' + item.source_item_id];
    var workId = evidenceRow && String(evidenceRow.data.work_id || '');
    var workRow = workId ? sccLmsFindRow_(workById, workId) : null;
    var ambiguous = false;
    if (!workRow) {
      var candidates = allWorkData.filter(function(work) {
        return String(work.course_id) === String(course.course_id) && !claimedWorkIds[String(work.work_id)] && String(work.canonical_status || '').toUpperCase() !== 'ARCHIVED' && sccLmsNormalizeTitle_(work.title) === sccLmsNormalizeTitle_(item.title);
      });
      if (candidates.length === 1) workId = String(candidates[0].work_id);
      else {
        ambiguous = candidates.length > 1;
        workId = sccLmsNewWorkId_(usedWorkIds, course.course_id + '|' + item.source_item_id + '|' + item.title);
      }
      workRow = workId && sccLmsFindRow_(workById, workId);
      if (!workRow) {
        var createdWork = {
          work_id: workId,
          course_id: course.course_id,
          title: item.title,
          work_type: item.work_type,
          requirement: item.requirement,
          due_mode: item.due_mode,
          due_at: item.due_at,
          late_until: item.late_until,
          assessment_date: item.assessment_date,
          available_from: item.available_from,
          available_until: item.available_until,
          canonical_status: 'ACTIVE',
          primary_source_id: source.source_id,
          created_at: now,
          updated_at: now,
          notes: item.notes
        };
        var createdRowNumber = sccLmsAppendRow_(workTable, createdWork);
        workRow = {rowNumber: createdRowNumber, data: createdWork};
        workById[workId] = [workRow];
        allWorkData.push(createdWork);
        createdWorkCount += 1;
        changed = true;
      }
    }
    workId = String(workRow.data.work_id);
    claimedWorkIds[workId] = true;
    if (workIds.indexOf(workId) === -1) workIds.push(workId);
    var manual = manualByWork[workId] || null;
    var nextWork = Object.assign({}, workRow.data, {
      course_id: course.course_id,
      title: manual && String(manual.title_override || '').trim() ? workRow.data.title : item.title,
      work_type: item.work_type,
      requirement: manual && String(manual.requirement_override || '').trim() ? workRow.data.requirement : item.requirement,
      due_mode: item.due_mode,
      due_at: manual && String(manual.due_override_at || '').trim() ? workRow.data.due_at : item.due_at,
      late_until: item.late_until,
      assessment_date: item.assessment_date,
      available_from: item.available_from,
      available_until: item.available_until,
      canonical_status: 'ACTIVE',
      primary_source_id: source.source_id,
      updated_at: now,
      notes: item.notes || workRow.data.notes || ''
    });
    if (sccLmsWorkChanged_(workRow.data, nextWork)) {
      if (String(workRow.data.work_id) === workId && workRow.data.created_at) updatedWorkCount += 1;
      sccLmsSetRow_(workTable, workRow.rowNumber, nextWork);
      workRow.data = nextWork;
      changed = true;
    }
    var nextEvidence = {
      evidence_id: evidenceId,
      work_id: workId,
      course_id: course.course_id,
      source_id: source.source_id,
      source_item_id: item.source_item_id,
      observed_title: item.title,
      observed_due_at: item.due_at,
      observed_assessment_date: item.assessment_date,
      observed_available_from: item.available_from,
      observed_available_until: item.available_until,
      source_anchor: item.source_locator,
      source_text: item.source_text,
      observed_at: now,
      active: true
    };
    if (evidenceRow) {
      if (sccLmsEvidenceChanged_(evidenceRow.data, nextEvidence)) {
        sccLmsSetRow_(evidenceTable, evidenceRow.rowNumber, nextEvidence);
        evidenceRow.data = nextEvidence;
        changed = true;
      }
    } else {
      var evidenceRowNumber = sccLmsAppendRow_(evidenceTable, nextEvidence);
      evidenceRow = {rowNumber: evidenceRowNumber, data: nextEvidence};
      evidenceById[evidenceId] = [evidenceRow];
      evidenceBySourceItem[source.source_id + '|' + item.source_item_id] = evidenceRow;
      changed = true;
    }
    evidenceCount += 1;
    if (ambiguous) {
      sccLmsUpsertIssue_(issueTable, sccLmsIssue_(course.course_id, workId, source.source_id, item.source_item_id, 'AMBIGUOUS_SOURCE_MATCH', 'WARN', 'Course-plan item matched multiple canonical titles; a new stable work item was retained for manual reconciliation.'));
    } else {
      sccLmsResolveIssue_(issueTable, course.course_id, workId, source.source_id, item.source_item_id, 'AMBIGUOUS_SOURCE_MATCH');
    }
  });
  evidenceTable.rows.slice().forEach(function(row) {
    var data = row.data;
    if (String(data.course_id) !== String(course.course_id) || String(data.source_id) !== String(source.source_id) || !sccTruthy_(data.active) || incomingKeys[String(data.source_item_id)]) return;
    var missing = Object.assign({}, data, {active: false, observed_at: now});
    sccLmsSetRow_(evidenceTable, row.rowNumber, missing);
    row.data = missing;
    changed = true;
    sccLmsUpsertIssue_(issueTable, sccLmsIssue_(course.course_id, String(data.work_id || ''), source.source_id, String(data.source_item_id || ''), 'SOURCE_DISAPPEARED', 'WARN', 'The course-plan import no longer contains this source item; the canonical work item and prior evidence were preserved.'));
  });
  workTable.rows.forEach(function(row) {
    if (String(row.data.course_id) !== String(course.course_id) || String(row.data.canonical_status || '').toUpperCase() === 'ARCHIVED') return;
    var nextStatus = sccLmsHasActiveEvidence_(evidenceTable.rows, row.data.work_id) ? 'ACTIVE' : 'SOURCE_MISSING';
    if (String(row.data.canonical_status) !== nextStatus) {
      var next = Object.assign({}, row.data, {canonical_status: nextStatus, updated_at: now});
      sccLmsSetRow_(workTable, row.rowNumber, next);
      row.data = next;
      changed = true;
    }
    var conflict = sccLmsRecordWorkConflict_(issueTable, course.course_id, row.data.work_id, evidenceTable.rows, sourceTable.rows);
    if (conflict.changed) changed = true;
  });
  sccSetSystemValues_(spreadsheet, {
    school_lms_schema_version: 2,
    school_lms_status: 'ACTIVE',
    college_course_count: sccLmsData_(courseTable).filter(function(row) { return sccTruthy_(row.active); }).length,
    last_course_plan_import_at: now,
    last_course_plan_import_source_id: source.source_id
  });
  return {
    operation: 'import_course_plan',
    course_id: course.course_id,
    source_id: source.source_id,
    imported_count: items.length,
    created_work_count: createdWorkCount,
    updated_work_count: updatedWorkCount,
    evidence_count: evidenceCount,
    work_ids: workIds,
    changed: changed,
    timing_ms: {backend_total: Date.now() - startedAtMs}
  };
}


function sccLmsSourceTypeForCourse_(sourceTable, courseId, sourceType) {
  var found = null;
  sourceTable.rows.forEach(function(row) {
    if (String(row.data.course_id) === String(courseId) && String(row.data.source_type).toUpperCase() === String(sourceType).toUpperCase()) found = row;
  });
  return found;
}


function sccLmsSetWorkStatus_(spreadsheet, request) {
  var startedAtMs = Date.now();
  var workId = sccLmsText_(request.work_id, 'work_id', 240, true);
  var status = sccLmsRequiredEnum_(request.status, 'status', ['DONE', 'NOT_DONE']);
  var workTable = sccLmsTable_(spreadsheet, 'WorkItems');
  var manualTable = sccLmsTable_(spreadsheet, 'ManualState');
  var workRow = sccLmsFindRow_(sccLmsRowsById_(workTable, 'work_id'), workId);
  if (!workRow) throw new Error('Unknown work_id.');
  var dueOverride = sccLmsNormalizeDateTime_(request.due_override_at, 'due_override_at', true);
  var requirementOverride = sccLmsOptionalEnum_(request.requirement_override, 'requirement_override', ['REQUIRED', 'OPTIONAL', 'CONDITIONAL', 'CATCH_UP']);
  var titleOverride = sccLmsText_(request.title_override, 'title_override', 500, false);
  var appendNote = sccLmsSafeSourceText_(request.manual_note_append, 1000);
  var updatedBy = sccLmsText_(request.updated_by || 'chatgpt', 'updated_by', 120, false) || 'chatgpt';
  var existing = sccLmsFindRow_(sccLmsRowsById_(manualTable, 'work_id'), workId);
  var prior = existing ? existing.data : {work_id: workId, status: 'NOT_DONE', status_set_at: '', due_override_at: '', requirement_override: '', title_override: '', manual_note: '', updated_at: '', updated_by: ''};
  var notes = String(prior.manual_note || '').trim();
  if (appendNote && notes.split('\n').indexOf(appendNote) === -1) notes = notes ? notes + '\n' + appendNote : appendNote;
  notes = notes.slice(-2000);
  var changed = String(prior.status || 'NOT_DONE') !== status || String(prior.due_override_at || '') !== dueOverride || String(prior.requirement_override || '') !== requirementOverride || String(prior.title_override || '') !== titleOverride || String(prior.manual_note || '') !== notes;
  var now = sccLmsNow_();
  var next = {
    work_id: workId,
    status: status,
    status_set_at: changed && String(prior.status || 'NOT_DONE') !== status ? now : String(prior.status_set_at || ''),
    due_override_at: dueOverride,
    requirement_override: requirementOverride,
    title_override: titleOverride,
    manual_note: notes,
    updated_at: changed ? now : String(prior.updated_at || ''),
    updated_by: changed ? updatedBy : String(prior.updated_by || '')
  };
  if (existing) { sccLmsSetRow_(manualTable, existing.rowNumber, next); existing.data = next; }
  else sccLmsAppendRow_(manualTable, next);
  return {
    operation: 'set_work_status',
    work_id: workId,
    status: status,
    changed: changed,
    manual_state: next,
    timing_ms: {backend_total: Date.now() - startedAtMs}
  };
}


function sccLmsResolveBlackboardDueConflict_(spreadsheet, request) {
  var startedAtMs = Date.now();
  var courseId = sccLmsText_(request.course_id, 'course_id', 180, true);
  var title = sccLmsText_(request.title, 'title', 500, true);
  var expectedPdfDue = sccLmsNormalizeDateTime_(request.expected_pdf_due_at, 'expected_pdf_due_at', false);
  var expectedBlackboardDue = sccLmsNormalizeDateTime_(request.expected_blackboard_due_at, 'expected_blackboard_due_at', false);
  if (sccLmsDateKey_(expectedPdfDue) === sccLmsDateKey_(expectedBlackboardDue)) throw new Error('Expected due dates must conflict.');
  var courseTable = sccLmsTable_(spreadsheet, 'LmsCourses');
  var sourceTable = sccLmsTable_(spreadsheet, 'CourseSources');
  var workTable = sccLmsTable_(spreadsheet, 'WorkItems');
  var evidenceTable = sccLmsTable_(spreadsheet, 'WorkEvidence');
  var issueTable = sccLmsTable_(spreadsheet, 'Reconciliation');
  var course = sccLmsFindRow_(sccLmsRowsById_(courseTable, 'course_id'), courseId);
  if (!course || !sccTruthy_(course.data.active)) throw new Error('Unknown or inactive LMS course.');
  var normalizedTitle = sccLmsNormalizeTitle_(title);
  var matches = workTable.rows.filter(function(row) {
    return String(row.data.course_id) === courseId && String(row.data.canonical_status || '').toUpperCase() !== 'ARCHIVED' && sccLmsNormalizeTitle_(row.data.title) === normalizedTitle;
  });
  if (matches.length !== 1) throw new Error('Conflict title did not identify exactly one active WorkItem.');
  var workRow = matches[0];
  var workId = String(workRow.data.work_id || '');
  var sourceRows = sourceTable.rows.map(function(row) { return row.data; });
  var activeEvidence = sccLmsEvidenceForWork_(evidenceTable.rows, workId);
  var blackboardEvidence = activeEvidence.filter(function(row) {
    var source = sccLmsSourceById_(sourceRows, row.data.source_id);
    return source && sccTruthy_(source.active) && String(source.source_type || '').toUpperCase() === 'BLACKBOARD_ICS' &&
      sccLmsNormalizeDateTime_(row.data.observed_due_at, 'observed_due_at', false) === expectedBlackboardDue;
  });
  var pdfEvidence = activeEvidence.filter(function(row) {
    var source = sccLmsSourceById_(sourceRows, row.data.source_id);
    return source && sccTruthy_(source.active) && String(source.source_type || '').toUpperCase() === 'COURSE_PLAN_PDF' &&
      sccLmsNormalizeDateTime_(row.data.observed_due_at, 'observed_due_at', false) === expectedPdfDue;
  });
  if (blackboardEvidence.length !== 1) throw new Error('Expected exactly one active Blackboard ICS due-date claim.');
  if (!pdfEvidence.length) throw new Error('Expected active course-plan PDF due-date evidence was not found.');
  var conflictState = sccLmsDueConflictState_(evidenceTable.rows, workId, sourceRows);
  if (!conflictState.conflicting) throw new Error('WorkItem no longer has an active due-date conflict.');
  var issueId = sccLmsIssueId_(courseId, workId, '', '', 'CONFLICTING_DUE_DATE');
  var issueRow = sccLmsFindRow_(sccLmsRowsById_(issueTable, 'issue_id'), issueId);
  if (!issueRow) throw new Error('Corresponding CONFLICTING_DUE_DATE reconciliation record was not found.');
  var now = sccLmsNow_();
  var nextWork = Object.assign({}, workRow.data, {
    due_mode: 'DUE',
    due_at: expectedBlackboardDue,
    primary_source_id: String(blackboardEvidence[0].data.source_id),
    updated_at: now
  });
  var workChanged = sccLmsWorkChanged_(workRow.data, nextWork);
  if (workChanged) {
    sccLmsSetRow_(workTable, workRow.rowNumber, nextWork);
    workRow.data = nextWork;
  }
  var claims = conflictState.claims.map(function(claim) { return claim.source_type + ' claims ' + claim.due_at; });
  var resolutionDetails = 'Active evidence contains conflicting due dates: ' + claims.join('; ') + '. ' +
    sccLmsDueResolutionMarker_(conflictState.fingerprint) +
    ' Resolution: live Blackboard ICS was selected as the authoritative current planning date; course-plan PDF evidence is preserved for auditability.';
  var nextIssue = Object.assign({}, issueRow.data, {
    details: sccLmsSafeSourceText_(resolutionDetails, 1200),
    status: 'RESOLVED',
    resolved_at: String(issueRow.data.status || '').toUpperCase() === 'RESOLVED' && issueRow.data.resolved_at ? issueRow.data.resolved_at : now
  });
  var issueChanged = JSON.stringify(sccObjectToRow_(issueRow.data, SCC_LITE.HEADERS.Reconciliation)) !== JSON.stringify(sccObjectToRow_(nextIssue, SCC_LITE.HEADERS.Reconciliation));
  if (issueChanged) {
    sccLmsSetRow_(issueTable, issueRow.rowNumber, nextIssue);
    issueRow.data = nextIssue;
  }
  return {
    operation: 'resolve_blackboard_due_conflict',
    course_id: courseId,
    work_id: workId,
    title: String(workRow.data.title || title),
    canonical_due_at: expectedBlackboardDue,
    authoritative_source_id: String(blackboardEvidence[0].data.source_id),
    preserved_evidence: activeEvidence.map(function(row) {
      var source = sccLmsSourceById_(sourceRows, row.data.source_id);
      return {
        evidence_id: String(row.data.evidence_id || ''),
        source_id: String(row.data.source_id || ''),
        source_type: String(source && source.source_type || ''),
        observed_due_at: sccLmsNormalizeDateTime_(row.data.observed_due_at, 'observed_due_at', false)
      };
    }),
    reconciliation_issue_id: issueId,
    reconciliation_status: 'RESOLVED',
    changed: workChanged || issueChanged,
    manual_state_touched: false,
    legacy_manual_done_touched: false,
    timing_ms: {backend_total: Date.now() - startedAtMs}
  };
}


function sccLmsMatchIcsWorkRequest_(workRows, courseId, event) {
  var works = workRows.filter(function(row) { return String(row.data.course_id) === String(courseId); }).map(function(row) { return row.data; });
  return sccLmsMatchIcsWork_(works, Object.assign({}, event, {course_id: courseId}));
}


function sccSyncIcs_(spreadsheet, request) {
  var startedAtMs = Date.now();
  var courseId = sccLmsText_(request.course_id, 'course_id', 180, true);
  var sourceId = sccLmsText_(request.source_id, 'source_id', 240, true);
  if (sourceId.indexOf('src:' + courseId + ':') !== 0) throw new Error('source_id must belong to course_id.');
  var feedFetchedAt = sccLmsNormalizeDateTime_(request.feed_fetched_at, 'feed_fetched_at', false);
  var ttlSeconds = Number(request.ttl_seconds || 14400);
  if (!isFinite(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 604800) throw new Error('ttl_seconds is outside the allowed range.');
  if (!Array.isArray(request.events) || request.events.length > SCC_LITE.LMS_MAX_EVIDENCE) throw new Error('events is invalid or too large.');
  var allEvents = request.events.map(sccLmsValidateIcsEvent_);
  var seen = {};
  allEvents.forEach(function(event) { if (seen[event.source_item_id]) throw new Error('Duplicate ICS UID.'); seen[event.source_item_id] = true; });
  var courseTable = sccLmsTable_(spreadsheet, 'LmsCourses');
  var sourceTable = sccLmsTable_(spreadsheet, 'CourseSources');
  var workTable = sccLmsTable_(spreadsheet, 'WorkItems');
  var evidenceTable = sccLmsTable_(spreadsheet, 'WorkEvidence');
  var manualTable = sccLmsTable_(spreadsheet, 'ManualState');
  var issueTable = sccLmsTable_(spreadsheet, 'Reconciliation');
  var course = sccLmsFindRow_(sccLmsRowsById_(courseTable, 'course_id'), courseId);
  if (!course || !sccTruthy_(course.data.active)) throw new Error('Unknown or inactive LMS course.');
  var source = sccLmsFindRow_(sccLmsRowsById_(sourceTable, 'source_id'), sourceId);
  if (!source || String(source.data.course_id) !== courseId || String(source.data.source_type).toUpperCase() !== 'BLACKBOARD_ICS') throw new Error('Unknown Blackboard ICS source.');
  var refreshMode = ttlSeconds % 3600 === 0 ? 'PT' + Math.round(ttlSeconds / 3600) + 'H' : 'PT' + Math.round(ttlSeconds / 60) + 'M';
  var sourceNext = Object.assign({}, source.data, {active: true, refresh_mode: refreshMode, last_checked_at: feedFetchedAt, notes: sccLmsSafeSourceText_(source.data.notes, 1200)});
  sccLmsSetRow_(sourceTable, source.rowNumber, sourceNext);
  source.data = sourceNext;
  var canonicalWorks = workTable.rows.map(function(row) { return row.data; }).filter(function(work) {
    return String(work.course_id) === courseId;
  });
  var existingLinkedBySourceItem = {};
  var workById = sccLmsRowsById_(workTable, 'work_id');
  evidenceTable.rows.forEach(function(row) {
    if (String(row.data.course_id) === courseId && String(row.data.source_id) === sourceId && String(row.data.work_id || '')) {
      existingLinkedBySourceItem[String(row.data.source_item_id)] = row;
    }
  });
  var events = [], ignoredEventIds = {}, scopeReasonCounts = {};
  allEvents.forEach(function(event) {
    var scope = sccLmsScopeIcsEvent_(course.data, canonicalWorks, event);
    var priorEvidence = existingLinkedBySourceItem[event.source_item_id];
    var priorWork = priorEvidence ? sccLmsFindRow_(workById, priorEvidence.data.work_id) : null;
    if (!scope.in_scope && priorWork && sccLmsIcsTitleMatch_(event.title, priorWork.data.title)) {
      scope = {in_scope: true, reason: 'EXISTING_LINK', match: scope.match};
    }
    scopeReasonCounts[scope.reason] = (scopeReasonCounts[scope.reason] || 0) + 1;
    if (scope.in_scope) events.push(event);
    else ignoredEventIds[event.source_item_id] = true;
  });
  var scopedSeen = {};
  events.forEach(function(event) { scopedSeen[event.source_item_id] = true; });
  var evidenceById = sccLmsRowsById_(evidenceTable, 'evidence_id');
  var evidenceBySourceItem = {};
  evidenceTable.rows.forEach(function(row) { evidenceBySourceItem[sourceId + '|' + String(row.data.source_item_id)] = row; });
  var manualByWork = sccLmsManualMap_(manualTable);
  var changed = false, linkedCount = 0, unlinkedCount = 0, reappearedCount = 0;
  var impactedWorkIds = {};
  events.forEach(function(event) {
    var evidenceId = sccLmsNewEvidenceId_(sourceId, event.source_item_id);
    var evidenceRow = sccLmsFindRow_(evidenceById, evidenceId) || evidenceBySourceItem[sourceId + '|' + event.source_item_id];
    var workId = evidenceRow ? String(evidenceRow.data.work_id || '') : '';
    var existingWork = workId ? sccLmsFindRow_(workById, workId) : null;
    var match = existingWork ? {work: existingWork.data, score: 100, ambiguous: false, candidates: []} : sccLmsMatchIcsWorkRequest_(workTable.rows, courseId, event);
    if (match.work && !match.ambiguous) {
      workId = String(match.work.work_id);
      linkedCount += 1;
      impactedWorkIds[workId] = true;
      var manual = manualByWork[workId] || null;
      var nextWork = Object.assign({}, match.work, {
        title: match.work.title,
        due_at: manual && String(manual.due_override_at || '').trim() ? match.work.due_at : event.due_at,
        due_mode: 'DUE',
        primary_source_id: sourceId,
        canonical_status: 'ACTIVE',
        updated_at: feedFetchedAt,
        notes: match.work.notes || ''
      });
      var matchedRow = sccLmsFindRow_(workById, workId);
      if (matchedRow && sccLmsWorkChanged_(matchedRow.data, nextWork)) { sccLmsSetRow_(workTable, matchedRow.rowNumber, nextWork); matchedRow.data = nextWork; changed = true; }
      if (sccLmsResolveIcsIssue_(issueTable, courseId, workId, sourceId, event.source_item_id, 'UNLINKED_ICS_EVENT')) changed = true;
    } else {
      workId = '';
      unlinkedCount += 1;
      sccLmsUpsertIssue_(issueTable, sccLmsIssue_(courseId, '', sourceId, event.source_item_id, 'UNLINKED_ICS_EVENT', match.ambiguous ? 'WARN' : 'INFO', match.ambiguous ? 'ICS event matched multiple plausible canonical work items; it remains separate evidence until reconciled.' : 'ICS event has no conservative canonical work-item match; it remains evidence without creating a duplicate work item.'));
    }
    var nextEvidence = {
      evidence_id: evidenceId,
      work_id: workId,
      course_id: courseId,
      source_id: sourceId,
      source_item_id: event.source_item_id,
      observed_title: event.title,
      observed_due_at: event.due_at,
      source_anchor: event.source_anchor,
      source_text: sccLmsSafeSourceText_([event.description, event.location].filter(Boolean).join(' | '), 4000),
      observed_at: feedFetchedAt,
      active: true
    };
    if (evidenceRow) {
      if (!sccTruthy_(evidenceRow.data.active)) reappearedCount += 1;
      if (sccLmsEvidenceChanged_(evidenceRow.data, nextEvidence)) { sccLmsSetRow_(evidenceTable, evidenceRow.rowNumber, nextEvidence); evidenceRow.data = nextEvidence; changed = true; }
    } else {
      var evidenceRowNumber = sccLmsAppendRow_(evidenceTable, nextEvidence);
      evidenceRow = {rowNumber: evidenceRowNumber, data: nextEvidence};
      evidenceById[evidenceId] = [evidenceRow];
      changed = true;
    }
    if (workId && sccLmsResolveIcsIssue_(issueTable, courseId, workId, sourceId, event.source_item_id, 'SOURCE_DISAPPEARED')) changed = true;
  });
  evidenceTable.rows.slice().forEach(function(row) {
    var data = row.data;
    var sourceItemId = String(data.source_item_id || '');
    if (String(data.course_id) !== courseId || String(data.source_id) !== sourceId || scopedSeen[sourceItemId]) return;
    if (ignoredEventIds[sourceItemId]) {
      if (sccTruthy_(data.active)) {
        var ignored = Object.assign({}, data, {active: false, observed_at: feedFetchedAt});
        sccLmsSetRow_(evidenceTable, row.rowNumber, ignored);
        row.data = ignored;
        changed = true;
        if (data.work_id) impactedWorkIds[String(data.work_id)] = true;
      }
      if (sccLmsResolveIssue_(issueTable, courseId, String(data.work_id || ''), sourceId, sourceItemId, 'UNLINKED_ICS_EVENT')) changed = true;
      if (sccLmsResolveIssue_(issueTable, courseId, String(data.work_id || ''), sourceId, sourceItemId, 'SOURCE_DISAPPEARED')) changed = true;
      return;
    }
    if (!sccTruthy_(data.active) || seen[sourceItemId]) return;
    var missing = Object.assign({}, data, {active: false, observed_at: feedFetchedAt});
    sccLmsSetRow_(evidenceTable, row.rowNumber, missing);
    row.data = missing;
    changed = true;
    sccLmsUpsertIssue_(issueTable, sccLmsIssue_(courseId, String(data.work_id || ''), sourceId, String(data.source_item_id || ''), 'SOURCE_DISAPPEARED', 'WARN', 'The Blackboard ICS feed no longer contains this event; prior evidence and canonical work identity were preserved.'));
    if (data.work_id) impactedWorkIds[String(data.work_id)] = true;
  });
  issueTable.rows.slice().forEach(function(row) {
    var issue = row.data;
    var issueType = String(issue.issue_type || '');
    var sourceItemId = String(issue.source_item_id || '');
    if (String(issue.course_id) !== courseId || String(issue.source_id) !== sourceId || !ignoredEventIds[sourceItemId] || ['UNLINKED_ICS_EVENT', 'SOURCE_DISAPPEARED'].indexOf(issueType) === -1) return;
    if (sccLmsResolveIssue_(issueTable, courseId, String(issue.work_id || ''), sourceId, sourceItemId, issueType)) changed = true;
  });
  workTable.rows.forEach(function(row) {
    if (!impactedWorkIds[String(row.data.work_id)]) return;
    var nextStatus = sccLmsHasActiveEvidence_(evidenceTable.rows, row.data.work_id) ? 'ACTIVE' : 'SOURCE_MISSING';
    if (String(row.data.canonical_status) !== nextStatus) {
      var next = Object.assign({}, row.data, {canonical_status: nextStatus, updated_at: feedFetchedAt});
      sccLmsSetRow_(workTable, row.rowNumber, next); row.data = next; changed = true;
    }
    var conflict = sccLmsRecordWorkConflict_(issueTable, courseId, row.data.work_id, evidenceTable.rows, sourceTable.rows);
    if (conflict.changed) changed = true;
  });
  sccSetSystemValues_(spreadsheet, {
    blackboard_ics_last_attempt_at: feedFetchedAt,
    blackboard_ics_last_success_at: feedFetchedAt,
    blackboard_ics_status: 'OK',
    blackboard_ics_last_error: '',
    blackboard_ics_ttl_seconds: Math.round(ttlSeconds)
  });
  return {
    operation: 'sync_ics',
    course_id: courseId,
    source_id: sourceId,
    event_count: allEvents.length,
    scoped_event_count: events.length,
    ignored_event_count: allEvents.length - events.length,
    scope_reason_counts: scopeReasonCounts,
    linked_count: linkedCount,
    unlinked_count: unlinkedCount,
    reappeared_count: reappearedCount,
    changed: changed,
    timing_ms: {backend_total: Date.now() - startedAtMs}
  };
}


function sccRecordIcsHealth_(spreadsheet, request) {
  var courseId = sccLmsText_(request.course_id, 'course_id', 180, true);
  var sourceId = sccLmsText_(request.source_id, 'source_id', 240, true);
  var status = sccLmsRequiredEnum_(request.status, 'status', ['OK', 'ERROR', 'NOT_CONFIGURED', 'SKIPPED_TTL']);
  var checkedAt = sccLmsNormalizeDateTime_(request.checked_at || sccLmsNow_(), 'checked_at', false);
  var error = sccLmsSafeSourceText_(request.error, 700);
  var updates = {
    blackboard_ics_last_attempt_at: checkedAt,
    blackboard_ics_status: status,
    blackboard_ics_last_error: error
  };
  if (status === 'OK') updates.blackboard_ics_last_success_at = checkedAt;
  if (request.ttl_seconds !== undefined) updates.blackboard_ics_ttl_seconds = Number(request.ttl_seconds);
  sccSetSystemValues_(spreadsheet, updates);
  return {operation: 'record_ics_health', course_id: courseId, source_id: sourceId, status: status, changed: true, timing_ms: {backend_total: 0}};
}


function sccLmsSourcePublic_(source) {
  return {
    source_id: String(source.source_id || ''),
    course_id: String(source.course_id || ''),
    source_type: String(source.source_type || ''),
    source_name: String(source.source_name || ''),
    source_locator: String(source.source_locator || ''),
    refresh_mode: String(source.refresh_mode || ''),
    imported_at: sccApiValue_(source.imported_at),
    last_checked_at: sccApiValue_(source.last_checked_at),
    active: sccTruthy_(source.active),
    notes: String(source.notes || ''),
    logical_source_key: String(source.logical_source_key || ''),
    source_version: String(source.source_version || ''),
    source_revision: String(source.source_revision || '')
  };
}


function sccLmsIcsHealth_(system) {
  return {
    status: String(system.blackboard_ics_status || 'NOT_RUN'),
    last_attempt_at: sccApiValue_(system.blackboard_ics_last_attempt_at),
    last_success_at: sccApiValue_(system.blackboard_ics_last_success_at),
    last_error: String(system.blackboard_ics_last_error || ''),
    ttl_seconds: Number(system.blackboard_ics_ttl_seconds || 14400)
  };
}


function sccReadLmsStatus_(spreadsheet) {
  sccEnsureLmsWorkbook_(spreadsheet);
  var courseTable = sccLmsTable_(spreadsheet, 'LmsCourses');
  var sourceTable = sccLmsTable_(spreadsheet, 'CourseSources');
  var system = sccReadSystemMap_(spreadsheet);
  return {
    schema_version: Number(system.school_lms_schema_version || 2),
    status: String(system.school_lms_status || 'DESIGNED'),
    courses: sccLmsData_(courseTable).filter(function(course) { return sccTruthy_(course.active); }).map(function(course) {
      return {course_id: String(course.course_id), institution: String(course.institution || ''), course_code: String(course.course_code || ''), course_name: String(course.course_name || ''), term: String(course.term || ''), lms: String(course.lms || ''), timezone: String(course.timezone || SCC_LITE.TIMEZONE), active: true};
    }),
    sources: sccLmsData_(sourceTable).map(sccLmsSourcePublic_),
    blackboard_ics: sccLmsIcsHealth_(system)
  };
}


function sccBuildCollegeContext_(spreadsheet, requestedFrom, requestedTo) {
  var startedAtMs = Date.now();
  var timing = {};
  var stageStartedAtMs = Date.now();
  timing.schema_check = 0;
  var today = sccTodayKey_();
  var from = requestedFrom || sccAddDaysKey_(today, -7);
  var to = requestedTo || sccAddDaysKey_(today, 7);
  if (!sccIsDateKey_(from) || !sccIsDateKey_(to) || from > to) throw new Error('College context range must use YYYY-MM-DD dates.');
  if (sccDaySpan_(from, to) > SCC_LITE.LMS_MAX_WINDOW_DAYS) throw new Error('College context range is too large.');
  stageStartedAtMs = Date.now();
  var courseTable = sccLmsTable_(spreadsheet, 'LmsCourses');
  timing.courses_read = Date.now() - stageStartedAtMs;
  stageStartedAtMs = Date.now();
  var sourceTable = sccLmsTable_(spreadsheet, 'CourseSources');
  timing.sources_read = Date.now() - stageStartedAtMs;
  stageStartedAtMs = Date.now();
  var workTable = sccLmsTable_(spreadsheet, 'WorkItems');
  timing.work_items_read = Date.now() - stageStartedAtMs;
  stageStartedAtMs = Date.now();
  var evidenceTable = sccLmsTable_(spreadsheet, 'WorkEvidence');
  timing.work_evidence_read = Date.now() - stageStartedAtMs;
  stageStartedAtMs = Date.now();
  var manualTable = sccLmsTable_(spreadsheet, 'ManualState');
  timing.manual_state_read = Date.now() - stageStartedAtMs;
  stageStartedAtMs = Date.now();
  var issueTable = sccLmsTable_(spreadsheet, 'Reconciliation');
  timing.reconciliation_read = Date.now() - stageStartedAtMs;
  stageStartedAtMs = Date.now();
  var system = sccReadSystemMap_(spreadsheet);
  timing.system_read = Date.now() - stageStartedAtMs;
  var processingStartedAtMs = Date.now();
  var courses = sccLmsData_(courseTable).filter(function(course) { return sccTruthy_(course.active); });
  var courseMap = sccLmsCourseMap_(courseTable);
  var manualByWork = sccLmsManualMap_(manualTable);
  var sourceTypes = sccLmsSourceTypesById_(sourceTable);
  var sourceData = sccLmsData_(sourceTable);
  var sourceRows = sourceTable.rows.map(function(entry) { return entry.data; });
  var evidenceByWork = {};
  evidenceTable.rows.forEach(function(row) {
    if (!sccTruthy_(row.data.active) || !row.data.work_id) return;
    var evidenceWorkId = String(row.data.work_id);
    if (!evidenceByWork[evidenceWorkId]) evidenceByWork[evidenceWorkId] = [];
    evidenceByWork[evidenceWorkId].push(row);
  });
  var candidates = [];
  workTable.rows.forEach(function(row) {
    var work = row.data;
    var course = courseMap[String(work.course_id)];
    if (!course || !sccTruthy_(course.active) || String(work.canonical_status || '').toUpperCase() === 'ARCHIVED') return;
    var manual = manualByWork[String(work.work_id)] || null;
    var evidence = evidenceByWork[String(work.work_id)] || [];
    var due = sccLmsChooseDue_(work, evidence, manual, sourceRows);
    var dueKey = sccLmsDateKey_(due.due_at);
    var title = manual && String(manual.title_override || '').trim() ? String(manual.title_override) : String(work.title || '');
    var requirement = manual && String(manual.requirement_override || '').trim() ? String(manual.requirement_override) : String(work.requirement || 'REQUIRED');
    var selectedEvidence = evidence;
    if (!due.has_conflict && evidence.length > 1) {
      var selectedEvidenceId = due.evidence && due.evidence.length ? String(due.evidence[0].row.evidence_id || '') : '';
      selectedEvidence = selectedEvidenceId ? evidence.filter(function(entry) {
        return String(entry.data.evidence_id || '') === selectedEvidenceId;
      }).slice(0, 1) : evidence.slice(0, 1);
    }
    candidates.push({due_key: dueKey, assessment_key: String(work.assessment_date || ''), item: {
      work_id: String(work.work_id),
      course_id: String(work.course_id),
      course_code: String(course.course_code || ''),
      course_name: String(course.course_name || ''),
      institution: String(course.institution || ''),
      term: String(course.term || ''),
      title: title,
      work_type: String(work.work_type || 'OTHER'),
      requirement: requirement,
      due_mode: String(work.due_mode || (due.due_at ? 'DUE' : 'NONE')),
      due_at: due.due_at,
      late_until: String(work.late_until || ''),
      assessment_date: String(work.assessment_date || ''),
      available_from: String(work.available_from || ''),
      available_until: String(work.available_until || ''),
      status: manual && String(manual.status || '').toUpperCase() === 'DONE' ? 'DONE' : 'NOT_DONE',
      canonical_status: String(work.canonical_status || 'ACTIVE'),
      primary_source_id: String(work.primary_source_id || sccLmsChoosePrimarySource_(sourceTable.rows, evidenceTable.rows, work.course_id)),
      due_source: due.due_source,
      has_conflict: Boolean(due.has_conflict),
      manual_note: manual ? String(manual.manual_note || '') : '',
      manual_overrides: manual ? {
        due_override_at: String(manual.due_override_at || ''),
        requirement_override: String(manual.requirement_override || ''),
        title_override: String(manual.title_override || '')
      } : {due_override_at: '', requirement_override: '', title_override: ''},
      evidence: selectedEvidence.slice(0, 20).map(function(entry) {
        return {evidence_id: String(entry.data.evidence_id), source_id: String(entry.data.source_id), source_type: sourceTypes[String(entry.data.source_id)] || '', source_item_id: String(entry.data.source_item_id), observed_title: String(entry.data.observed_title || ''), observed_due_at: String(entry.data.observed_due_at || ''), observed_assessment_date: String(entry.data.observed_assessment_date || ''), observed_available_from: String(entry.data.observed_available_from || ''), observed_available_until: String(entry.data.observed_available_until || ''), source_anchor: String(entry.data.source_anchor || ''), source_text: String(entry.data.source_text || ''), observed_at: sccApiValue_(entry.data.observed_at), active: true};
      }),
      notes: String(work.notes || '')
    }});
  });
  var workItems = [];
  var returnedWorkIds = {};
  var upcomingFallbacks = [];
  courses.forEach(function(course) {
    var courseId = String(course.course_id);
    var courseCandidates = candidates.filter(function(candidate) { return String(candidate.item.course_id) === courseId; });
    var selected = courseCandidates.filter(function(candidate) {
      return (candidate.due_key && candidate.due_key >= from && candidate.due_key <= to) ||
        (candidate.assessment_key && candidate.assessment_key >= from && candidate.assessment_key <= to) ||
        sccLmsAssessmentSurfaces_(candidate.item.work_type, candidate.assessment_key, today);
    });
    var selectionMode = 'REQUESTED_RANGE';
    if (!selected.length) {
      selectionMode = 'NEAREST_UPCOMING';
      selected = courseCandidates.filter(function(candidate) {
        return candidate.due_key && candidate.due_key > to && candidate.item.status !== 'DONE';
      }).sort(function(left, right) {
        return left.due_key.localeCompare(right.due_key) || left.item.title.localeCompare(right.item.title);
      }).slice(0, 3);
      if (selected.length) upcomingFallbacks.push({
        course_id: courseId,
        item_count: selected.length,
        next_due_at: selected[0].item.due_at
      });
    }
    selected.forEach(function(candidate) {
      candidate.item.selection_mode = selectionMode === 'REQUESTED_RANGE' &&
        candidate.assessment_key && !(candidate.assessment_key >= from && candidate.assessment_key <= to) &&
        !(candidate.due_key && candidate.due_key >= from && candidate.due_key <= to) ?
        'ASSESSMENT_WINDOW' : selectionMode;
      workItems.push(candidate.item);
      returnedWorkIds[candidate.item.work_id] = true;
    });
  });
  workItems.sort(function(left, right) { return String(left.due_at || left.assessment_date || '9999').localeCompare(String(right.due_at || right.assessment_date || '9999')) || left.course_name.localeCompare(right.course_name) || left.title.localeCompare(right.title); });
  var unresolvedIssues = sccLmsData_(issueTable).filter(function(issue) {
    return String(issue.status || '').toUpperCase() !== 'RESOLVED' && (!issue.course_id || courses.some(function(course) { return String(course.course_id) === String(issue.course_id); }));
  });
  var relevantIssues = unresolvedIssues.filter(function(issue) {
    return !issue.work_id || returnedWorkIds[String(issue.work_id)];
  });
  var issues = relevantIssues.slice(-100).map(function(issue) {
    return {issue_id: String(issue.issue_id), course_id: String(issue.course_id || ''), work_id: String(issue.work_id || ''), source_id: String(issue.source_id || ''), source_item_id: String(issue.source_item_id || ''), issue_type: String(issue.issue_type || ''), severity: String(issue.severity || ''), details: String(issue.details || ''), status: String(issue.status || ''), created_at: sccApiValue_(issue.created_at)};
  });
  var integrityStartedAtMs = Date.now();
  var integrity = sccCheckIntegrityFromTables_(courseTable, sourceTable, workTable, evidenceTable, manualTable, issueTable);
  timing.integrity_build = Date.now() - integrityStartedAtMs;
  timing.context_processing = Date.now() - processingStartedAtMs;
  timing.lms_total = Date.now() - startedAtMs;
  return {
    target: {today: today, requested_range: {from: from, to: to}},
    courses: courses.map(function(course) { return {course_id: String(course.course_id), institution: String(course.institution || ''), course_code: String(course.course_code || ''), course_name: String(course.course_name || ''), term: String(course.term || ''), lms: String(course.lms || ''), timezone: String(course.timezone || SCC_LITE.TIMEZONE), active: true}; }),
    sources: sourceData.map(sccLmsSourcePublic_),
    work_items: workItems,
    reconciliation: issues,
    reconciliation_summary: {
      unresolved_count: unresolvedIssues.length,
      returned_count: issues.length,
      omitted_count: Math.max(0, unresolvedIssues.length - issues.length)
    },
    upcoming_fallbacks: upcomingFallbacks,
    selection_policy: {
      requested_range_items: true,
      assessment_windows: {quiz_test_days: 14, major_exam_days: 30},
      nearest_upcoming_when_course_empty: 3,
      full_evidence_only_for_conflicts: true
    },
    integrity: integrity,
    blackboard_ics: sccLmsIcsHealth_(system),
    source_precedence: ['MANUAL_STATE', 'BLACKBOARD_ICS', 'COURSE_PLAN_PDF', 'BLACKBOARD_REST', 'WORK_ITEM'],
    timing_ms: timing
  };
}


function sccCheckIntegrityFromTables_(courseTable, sourceTable, workTable, evidenceTable, manualTable, issueTable) {
  var courses = sccLmsData_(courseTable), works = sccLmsData_(workTable), evidences = sccLmsData_(evidenceTable), manuals = sccLmsData_(manualTable), issues = sccLmsData_(issueTable);
  var courseIds = {}, workIds = {}, evidenceIds = {}, duplicateWorkIds = [], duplicateEvidenceIds = [], orphanedManualState = [], orphanedEvidence = [], invalidCourseReferences = [];
  courses.forEach(function(course) { courseIds[String(course.course_id)] = true; });
  var workSeen = {}, evidenceSeen = {};
  works.forEach(function(work) {
    var id = String(work.work_id || '');
    if (workSeen[id]) duplicateWorkIds.push(id); workSeen[id] = true; workIds[id] = true;
    if (!courseIds[String(work.course_id)]) invalidCourseReferences.push(id);
  });
  evidences.forEach(function(evidence) {
    var id = String(evidence.evidence_id || '');
    if (evidenceSeen[id]) duplicateEvidenceIds.push(id); evidenceSeen[id] = true; evidenceIds[id] = true;
    if (evidence.work_id && !workIds[String(evidence.work_id)]) orphanedEvidence.push(id);
    if (!courseIds[String(evidence.course_id)]) invalidCourseReferences.push(id);
  });
  manuals.forEach(function(manual) { if (!workIds[String(manual.work_id)]) orphanedManualState.push(String(manual.work_id)); });
  var groups = {};
  works.filter(function(work) { return String(work.canonical_status || '').toUpperCase() !== 'ARCHIVED'; }).forEach(function(work) {
    var key = String(work.course_id) + '|' + sccLmsNormalizeTitle_(work.title) + '|' + sccLmsDateKey_(work.due_at);
    if (!groups[key]) groups[key] = []; groups[key].push(String(work.work_id));
  });
  var duplicateCandidates = Object.keys(groups).filter(function(key) { return groups[key].length > 1 && key.split('|')[1]; });
  var unresolved = issues.filter(function(issue) { return String(issue.status || '').toUpperCase() !== 'RESOLVED'; });
  var sourceConflicts = 0, resolvedSourceConflicts = 0;
  works.forEach(function(work) {
    var conflictState = sccLmsDueConflictState_(evidenceTable.rows, work.work_id, sourceTable.rows.map(function(row) { return row.data; }));
    if (!conflictState.conflicting) return;
    if (sccLmsResolvedDueConflictMatches_(issueTable, work.course_id, work.work_id, conflictState.fingerprint)) resolvedSourceConflicts += 1;
    else sourceConflicts += 1;
  });
  var staleIcsSources = [];
  var nowMs = Date.now();
  sourceTable.rows.forEach(function(row) {
    var source = row.data;
    if (!sccTruthy_(source.active) || String(source.source_type).toUpperCase() !== 'BLACKBOARD_ICS') return;
    var last = String(source.last_checked_at || '');
    var ttl = sccLmsRefreshSeconds_(source.refresh_mode);
    if (!last || isNaN(new Date(last).getTime()) || nowMs - new Date(last).getTime() > ttl * 1000) staleIcsSources.push(String(source.source_id));
  });
  var unlinkedIcs = evidences.filter(function(evidence) {
    return sccTruthy_(evidence.active) && !evidence.work_id && sourceTable.rows.some(function(row) { return String(row.data.source_id) === String(evidence.source_id) && String(row.data.source_type).toUpperCase() === 'BLACKBOARD_ICS'; });
  }).map(function(evidence) { return String(evidence.evidence_id); });
  return {
    ok: !duplicateWorkIds.length && !duplicateEvidenceIds.length && !orphanedManualState.length && !orphanedEvidence.length && !invalidCourseReferences.length && !duplicateCandidates.length && !sourceConflicts && !unresolved.length && !unlinkedIcs.length && !staleIcsSources.length,
    canonical_work_count: works.length,
    active_work_count: works.filter(function(work) { return String(work.canonical_status || '').toUpperCase() !== 'ARCHIVED'; }).length,
    evidence_count: evidences.length,
    active_evidence_count: evidences.filter(function(evidence) { return sccTruthy_(evidence.active); }).length,
    manual_state_count: manuals.length,
    unresolved_reconciliation: unresolved.length,
    duplicate_candidates: duplicateCandidates.length,
    duplicate_work_ids: duplicateWorkIds,
    duplicate_evidence_ids: duplicateEvidenceIds,
    orphaned_manual_state: orphanedManualState,
    orphaned_evidence: orphanedEvidence,
    invalid_course_references: invalidCourseReferences,
    unlinked_ics_events: unlinkedIcs,
    source_conflicts: sourceConflicts,
    resolved_source_conflicts: resolvedSourceConflicts,
    stale_ics_sources: staleIcsSources,
    course_plan_sources: sourceTable.rows.filter(function(row) { return String(row.data.source_type).toUpperCase() === 'COURSE_PLAN_PDF'; }).length,
    blackboard_ics_sources: sourceTable.rows.filter(function(row) { return String(row.data.source_type).toUpperCase() === 'BLACKBOARD_ICS'; }).length
  };
}


function sccLmsRefreshSeconds_(refreshMode) {
  var text = String(refreshMode || '').toUpperCase();
  var hours = text.match(/^PT(\d+(?:\.\d+)?)H$/);
  if (hours) return Math.max(60, Number(hours[1]) * 3600);
  var minutes = text.match(/^PT(\d+(?:\.\d+)?)M$/);
  if (minutes) return Math.max(60, Number(minutes[1]) * 60);
  var days = text.match(/^P(\d+(?:\.\d+)?)D$/);
  if (days) return Math.max(60, Number(days[1]) * 86400);
  return 14400;
}


function sccCheckIntegrity_(spreadsheet, courseId) {
  var result = sccCheckIntegrityFromTables_(sccLmsTable_(spreadsheet, 'LmsCourses'), sccLmsTable_(spreadsheet, 'CourseSources'), sccLmsTable_(spreadsheet, 'WorkItems'), sccLmsTable_(spreadsheet, 'WorkEvidence'), sccLmsTable_(spreadsheet, 'ManualState'), sccLmsTable_(spreadsheet, 'Reconciliation'));
  var system = sccReadSystemMap_(spreadsheet);
  if (courseId) result.course_id = courseId;
  result.blackboard_ics_status = String(system.blackboard_ics_status || 'NOT_RUN');
  result.blackboard_ics_last_attempt_at = sccApiValue_(system.blackboard_ics_last_attempt_at);
  result.blackboard_ics_last_success_at = sccApiValue_(system.blackboard_ics_last_success_at);
  result.blackboard_ics_last_error = String(system.blackboard_ics_last_error || '');
  return result;
}
