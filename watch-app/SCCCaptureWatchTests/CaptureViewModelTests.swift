import XCTest

@testable import SCCCaptureWatch

private final class TestCredentialStore: CaptureCredentialStoring {
	var value: String?

	func read() -> String? { value }
	func save(_ credential: String) throws { value = credential }
}

private final class TestUploader: CaptureUploading {
	var shouldFail = false
	var uploaded: [QueuedCapture] = []

	func upload(_ capture: QueuedCapture) async throws {
		if shouldFail { throw CaptureUploadError.network }
		uploaded.append(capture)
	}
}

@MainActor
final class CaptureViewModelTests: XCTestCase {
	func testWhitespaceOnlyCaptureIsRejectedWithoutQueueing() throws {
		let store = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "capture-secret"
		let model = CaptureViewModel(queue: store, credentialStore: credentials)
		model.draft = "   \n"
		model.capture()

		XCTAssertEqual(model.status, .emptyCapture)
		XCTAssertTrue(try store.all().isEmpty)
	}

	func testEditingDoesNotQueueUntilExplicitSaveAndPreservesMultilineText() throws {
		let store = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "capture-secret"
		let model = CaptureViewModel(queue: store, credentialStore: credentials)
		model.draft = " first line\nsecond line "
		model.draft += " appended"
		XCTAssertTrue(try store.all().isEmpty)
		let expected = model.draft
		model.capture()
		XCTAssertEqual(try store.all().map(\.rawText), [expected])
		XCTAssertEqual(model.draft, "")
		XCTAssertEqual(model.status, .captured)
	}

	func testClearDoesNotRemovePreviouslyQueuedCapture() throws {
		let store = InMemoryCaptureQueueStore()
		let model = CaptureViewModel(queue: store, credentialStore: TestCredentialStore())
		model.draft = "already saved"
		model.capture()
		model.draft = "unsaved edit"
		model.draft = ""
		XCTAssertEqual(try store.all().map(\.rawText), ["already saved"])
	}

	func testLocalSaveFailureRetainsDraftForRetry() {
		let store = InMemoryCaptureQueueStore()
		store.failEnqueue = true
		let model = CaptureViewModel(queue: store, credentialStore: TestCredentialStore())
		model.draft = "first line\nsecond line"
		model.capture()
		XCTAssertEqual(model.draft, "first line\nsecond line")
		XCTAssertEqual(model.status, .localSaveFailed)
	}

	func testFailedUploadKeepsLocalCapture() async throws {
		let store = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "capture-secret"
		let uploader = TestUploader()
		uploader.shouldFail = true
		let model = CaptureViewModel(
			queue: store,
			credentialStore: credentials,
			uploaderFactory: { _ in uploader },
		)
		model.draft = "quiz"
		model.capture()
		await model.syncPending()

		XCTAssertEqual(try store.all().count, 1)
		XCTAssertEqual(model.status, .waitingToSync)
		let queued = try store.all().first!
		uploader.shouldFail = false
		await model.syncPending()
		XCTAssertTrue(try store.all().isEmpty)
		XCTAssertEqual(uploader.uploaded.map(\.mutationID), [queued.mutationID])
	}

	func testAcknowledgedUploadRemovesLocalCapture() async throws {
		let store = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "capture-secret"
		let uploader = TestUploader()
		let model = CaptureViewModel(
			queue: store,
			credentialStore: credentials,
			uploaderFactory: { _ in uploader },
		)
		model.draft = "x"
		model.capture()
		await model.syncPending()

		XCTAssertTrue(try store.all().isEmpty)
		XCTAssertEqual(model.status, .synced)
		XCTAssertEqual(uploader.uploaded.map(\.rawText), ["x"])
	}
}

private final class InMemoryCaptureQueueStore: CaptureQueueStoring {
	private var captures: [QueuedCapture] = []
	var failEnqueue = false

	func all() throws -> [QueuedCapture] { captures }
	func enqueue(_ capture: QueuedCapture) throws {
		if failEnqueue { throw CaptureQueueError.notPersisted }
		captures.append(capture)
	}
	func remove(id: UUID) throws { captures.removeAll { $0.id == id } }
}

@MainActor
private final class ManualRetryClock {
	var waits: [(UInt64, CheckedContinuation<Void, Error>)] = []
	func sleep(_ ns: UInt64) async throws {
		try await withCheckedThrowingContinuation { waits.append((ns, $0)) }
	}
	func advance() {
		let pending = waits
		waits = []
		pending.forEach { $0.1.resume() }
	}
	func cancel() {
		let pending = waits
		waits = []
		pending.forEach { $0.1.resume(throwing: CancellationError()) }
	}
}

@MainActor
private final class ControlledUploader: CaptureUploading {
	var attempts: [QueuedCapture] = []
	var active = 0
	var maximumActive = 0
	var continuations: [CheckedContinuation<Void, Error>] = []
	func upload(_ capture: QueuedCapture) async throws {
		attempts.append(capture)
		active += 1
		maximumActive = max(maximumActive, active)
		defer { active -= 1 }
		try await withCheckedThrowingContinuation { continuations.append($0) }
	}
	func finish(_ error: Error? = nil) {
		let next = continuations.removeFirst()
		if let error { next.resume(throwing: error) } else { next.resume() }
	}
}

private final class LifecycleCredentialStore: CaptureCredentialStoring {
	var state: CaptureCredentialState = .temporarilyUnavailable
	var reads = 0
	func read() -> String? {
		if case .available(let value) = state { return value }
		return nil
	}
	func readState() -> CaptureCredentialState {
		reads += 1
		return state
	}
	func save(_ credential: String) throws { state = .available(credential) }
}

@MainActor
final class CaptureDeliveryRegressionTests: XCTestCase {
	private func until(_ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line)
		async
	{
		for _ in 0..<10000 {
			if condition() { return }
			await Task.yield()
		}
		XCTFail("Expected delivery state did not arrive", file: file, line: line)
	}

	func testSyncedReturnsToReadyAfterFiveSecondsWithoutChangingQueue() async throws {
		let queue = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "test"
		let clock = ManualRetryClock()
		let uploader = TestUploader()
		let model = CaptureViewModel(
			queue: queue, credentialStore: credentials, uploaderFactory: { _ in uploader },
			monitorConnectivity: false, statusSleep: { try await clock.sleep($0) })
		model.draft = "one"
		model.capture()
		model.start()
		await until { !clock.waits.isEmpty }
		XCTAssertEqual(model.status, .synced)
		XCTAssertEqual(clock.waits[0].0, 5_000_000_000)
		clock.advance()
		await until { model.status == .ready }
		XCTAssertTrue(try queue.all().isEmpty)
		XCTAssertEqual(uploader.uploaded.count, 1)
	}

	func testOldReadyTimerCannotOverwriteNewUploadOrFailure() async throws {
		let queue = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "test"
		let clock = ManualRetryClock()
		let uploader = ControlledUploader()
		let model = CaptureViewModel(
			queue: queue, credentialStore: credentials, uploaderFactory: { _ in uploader },
			monitorConnectivity: false, statusSleep: { try await clock.sleep($0) })
		model.draft = "one"
		model.capture()
		model.start()
		await until { uploader.active == 1 }
		uploader.finish()
		await until { !clock.waits.isEmpty }
		model.draft = "two"
		model.capture()
		await until { uploader.active == 1 }
		clock.advance()
		for _ in 0..<20 { await Task.yield() }
		XCTAssertEqual(model.status, .syncing)
		uploader.finish(CaptureUploadError.network)
		await until { !model.isSyncing }
		XCTAssertEqual(model.status, .waitingToSync)
		XCTAssertEqual(try queue.all().count, 1)
	}

	func testSaveStartsInitialUploadImmediatelyAndPreStartTriggersCannotPreventIt() async throws {
		for captureBeforeStart in [false, true] {
			let queue = InMemoryCaptureQueueStore()
			let credentials = TestCredentialStore()
			credentials.value = "persisted-credential"
			let uploader = ControlledUploader()
			let clock = ManualRetryClock()
			var credentialReceived: String?
			let model = CaptureViewModel(
				queue: queue, credentialStore: credentials,
				uploaderFactory: { credential in
					credentialReceived = credential
					return uploader
				}, monitorConnectivity: false, sleep: { try await clock.sleep($0) })
			if !captureBeforeStart { model.start() }
			model.draft = "first send"
			model.capture()
			if captureBeforeStart { model.start() }
			// All these arrive before the scheduled worker gets its first actor turn.
			model.retryPending(trigger: "activation")
			model.retryPending(trigger: "connectivity")
			await until { uploader.active == 1 }
			XCTAssertEqual(uploader.attempts.count, 1)
			XCTAssertTrue(credentialReceived == "persisted-credential")
			XCTAssertTrue(clock.waits.isEmpty)  // initial send has no backoff
			XCTAssertEqual(try queue.all(), uploader.attempts)
			XCTAssertEqual(model.diagnostics.last?.outcome, "upload-started")
			uploader.finish()
			await until { model.pendingCount == 0 && !model.isSyncing }
			XCTAssertEqual(model.status, .synced)
			clock.cancel()
		}
	}

	func testDebugBootstrapCannotOverwriteExistingOrTemporarilyUnavailableCredential() {
		let credentials = LifecycleCredentialStore()
		for state in [CaptureCredentialState.available("known-good"), .temporarilyUnavailable] {
			credentials.state = state
			_ = CaptureViewModel(
				credentialStore: credentials, monitorConnectivity: false,
				bootstrapCredential: "stray-environment-value")
			XCTAssertEqual(credentials.state, state)
		}
	}

	func testOverlappingActivationConnectivityAndCaptureNeverCancelOrStrandDrain() async throws {
		let queue = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "test-only"
		let uploader = ControlledUploader()
		let clock = ManualRetryClock()
		let model = CaptureViewModel(
			queue: queue, credentialStore: credentials, uploaderFactory: { _ in uploader },
			monitorConnectivity: false, sleep: { try await clock.sleep($0) })
		model.draft = "first\n原文 🧪"
		model.capture()
		let first = try XCTUnwrap(queue.all().first)
		model.start()
		await until { uploader.attempts.count == 1 }
		model.retryPending(trigger: "activation")
		model.retryPending(trigger: "connectivity")
		model.retryPending(trigger: "explicit")
		model.draft = "second"
		model.capture()
		XCTAssertEqual(uploader.active, 1)
		uploader.finish(CaptureUploadError.timeout)
		await until { !clock.waits.isEmpty }
		XCTAssertFalse(model.isSyncing)
		XCTAssertEqual(try queue.all().count, 2)
		XCTAssertEqual(model.nextRetryDelay, 5)
		clock.advance()
		await until { uploader.attempts.count == 2 }
		XCTAssertEqual(uploader.attempts[1], first)
		uploader.finish()
		await until { uploader.attempts.count == 3 }
		uploader.finish()
		await until { model.pendingCount == 0 && !model.isSyncing }
		XCTAssertEqual(uploader.maximumActive, 1)
		XCTAssertEqual(model.status, .synced)
		XCTAssertNil(model.nextRetryDelay)
		XCTAssertEqual(
			model.diagnostics.map(\.outcome).filter {
				!["durably-queued", "upload-started"].contains($0)
			}, ["timeout", "acknowledged", "acknowledged"])
		clock.cancel()
	}

	func testTemporaryCredentialUnavailableRecoversOnActivationWithoutReplacement() async throws {
		let queue = InMemoryCaptureQueueStore()
		let credentials = LifecycleCredentialStore()
		let uploader = TestUploader()
		let clock = ManualRetryClock()
		let model = CaptureViewModel(
			queue: queue, credentialStore: credentials, uploaderFactory: { _ in uploader },
			monitorConnectivity: false, sleep: { try await clock.sleep($0) })
		model.draft = "saved while locked"
		model.capture()
		model.start()
		await until { !clock.waits.isEmpty }
		XCTAssertEqual(model.status, .credentialUnavailable)
		XCTAssertTrue(model.hasCredential)
		XCTAssertEqual(try queue.all().count, 1)
		credentials.state = .available("existing-secret")
		model.retryPending(trigger: "activation")
		// Recording an upload precedes the model's acknowledgement/queue cleanup.
		await until { uploader.uploaded.count == 1 && model.pendingCount == 0 && !model.isSyncing }
		XCTAssertGreaterThanOrEqual(credentials.reads, 3)
		XCTAssertTrue(try queue.all().isEmpty)
		XCTAssertEqual(credentials.read(), "existing-secret")
		clock.cancel()
	}

	func testRelaunchKeepsExactCaptureAndMutationIdentity() async throws {
		let suite = "SCCCaptureRegression.\(UUID().uuidString)"
		let defaults = UserDefaults(suiteName: suite)!
		defer { defaults.removePersistentDomain(forName: suite) }
		let credentials = TestCredentialStore()
		credentials.value = "test"
		var first: CaptureViewModel? = CaptureViewModel(
			queue: UserDefaultsCaptureQueueStore(defaults: defaults),
			credentialStore: credentials,
			monitorConnectivity: false)
		first?.draft = "  多行\nnaïve 🧪  "
		first?.capture()
		let queued = try XCTUnwrap(UserDefaultsCaptureQueueStore(defaults: defaults).all().first)
		first = nil
		let uploader = TestUploader()
		let second = CaptureViewModel(
			queue: UserDefaultsCaptureQueueStore(defaults: defaults),
			credentialStore: credentials,
			uploaderFactory: { _ in uploader }, monitorConnectivity: false)
		second.start()
		await until { uploader.uploaded.count == 1 && second.pendingCount == 0 && !second.isSyncing }
		XCTAssertEqual(uploader.uploaded, [queued])
		XCTAssertEqual(uploader.uploaded[0].rawText, "  多行\nnaïve 🧪  ")
	}

	func testRejectedCredentialRemainsStoredAndSchedulesSlowRetry() async throws {
		let queue = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "keep-this-value"
		let uploader = ControlledUploader()
		let clock = ManualRetryClock()
		let model = CaptureViewModel(
			queue: queue, credentialStore: credentials, uploaderFactory: { _ in uploader },
			monitorConnectivity: false, sleep: { try await clock.sleep($0) })
		model.draft = "pending"
		model.capture()
		model.start()
		await until { uploader.active == 1 }
		uploader.finish(CaptureUploadError.forbidden)
		await until { !clock.waits.isEmpty }
		XCTAssertEqual(model.status, .credentialRejected)
		XCTAssertEqual(model.nextRetryDelay, 300)
		XCTAssertEqual(credentials.value, "keep-this-value")
		XCTAssertEqual(try queue.all().count, 1)
		XCTAssertEqual(model.diagnostics.last?.httpStatus, 403)
		clock.cancel()
	}

	func testBackoffIsCappedAndRepeatedFailuresKeepSameMutationID() async throws {
		let queue = InMemoryCaptureQueueStore()
		let credentials = TestCredentialStore()
		credentials.value = "test"
		let uploader = ControlledUploader()
		let clock = ManualRetryClock()
		let model = CaptureViewModel(
			queue: queue, credentialStore: credentials, uploaderFactory: { _ in uploader },
			monitorConnectivity: false, sleep: { try await clock.sleep($0) })
		model.draft = "persistent"
		model.capture()
		model.start()
		for expected in [5.0, 10, 20, 40, 80, 160, 300, 300] {
			await until { uploader.active == 1 }
			uploader.finish(CaptureUploadError.server(status: 500))
			await until { !clock.waits.isEmpty }
			XCTAssertEqual(model.nextRetryDelay, expected)
			clock.advance()
		}
		await until { uploader.active == 1 }
		uploader.finish()
		await until { model.pendingCount == 0 && !model.isSyncing }
		XCTAssertEqual(Set(uploader.attempts.map(\.mutationID)).count, 1)
		clock.cancel()
	}
}

@MainActor
final class DictationRegressionTests: XCTestCase {
	private func snapshot(_ final: String, _ interim: String = "", state: String = "listening") -> DictationSnapshot {
		DictationSnapshot(id: "session", sequence: 0, finalText: final, interimText: interim,
			state: state, error: nil, reason: nil,
			quota: DictationQuota(day: "2026-09-16", percent: 1, canStart: true, resetAt: "2026-09-17T00:00:00Z"))
	}
	func testInterimsReplaceAndOnlyFinalTextCommitsWithoutChangingBase() {
		var text = DictationTranscript(baseDraft: "  Finish Calc 2.3\n")
		text.update(snapshot("", "and do"))
		text.update(snapshot("", "and do the FRQ"))
		XCTAssertEqual(text.preview, "  Finish Calc 2.3\nand do the FRQ")
		XCTAssertEqual(text.committed, text.baseDraft)
		text.update(snapshot("and do the FRQ", "tomorrow"))
		text.update(snapshot("and do the FRQ", "tomorrow"))
		XCTAssertEqual(text.committed, "  Finish Calc 2.3\nand do the FRQ")
		XCTAssertEqual(DictationTranscript.join("One", "two"), "One two")
		XCTAssertEqual(DictationTranscript.join("One", ", two"), "One, two")
	}
	func testDoneStopsMicrophoneFlushesAndCommitsOnlyFinalText() async {
		let audio = FakeDictationAudio()
		let server = FakeDictationServer(update: snapshot("do the", "FRQ"), finished: snapshot("do the FRQ", state: "finished"))
		let model = DictationViewModel(baseDraft: "Existing", audio: audio, client: server,
			pause: { try await Task.sleep(nanoseconds: 1_000_000) })
		model.start()
		await until { model.transcript.interimText == "FRQ" }
		XCTAssertEqual(model.transcript.committed, "Existing do the")
		model.done()
		XCTAssertFalse(audio.running)
		await until { model.completed }
		XCTAssertEqual(model.transcript.committed, "Existing do the FRQ")
		XCTAssertEqual(server.finishes, 1)
		XCTAssertEqual(server.sequences, [0])
		model.cancel()
	}
	func testCancelRetainsExactBaseAndNeverFinalizesOrCompletes() async {
		let audio = FakeDictationAudio()
		let server = FakeDictationServer(update: snapshot("New text", "maybe"), finished: snapshot("New text", state: "finished"))
		let model = DictationViewModel(baseDraft: "Original\n ", audio: audio, client: server,
			pause: { try await Task.sleep(nanoseconds: 1_000_000) })
		model.start()
		await until { model.transcript.finalText == "New text" }
		model.cancel()
		await until { server.cancels > 0 }
		XCTAssertEqual(model.transcript.baseDraft, "Original\n ")
		XCTAssertFalse(model.completed)
		XCTAssertFalse(audio.running)
		XCTAssertEqual(server.finishes, 0)
	}
	func testMicrophoneDenialNeverStartsBackendSession() async {
		let audio = FakeDictationAudio(); audio.allowed = false
		let server = FakeDictationServer(update: snapshot(""), finished: snapshot("", state: "finished"))
		let model = DictationViewModel(baseDraft: "Original", audio: audio, client: server)
		model.start()
		await until { model.ended }
		XCTAssertEqual(server.starts, 0)
		XCTAssertEqual(model.transcript.committed, "Original")
		XCTAssertFalse(model.completed)
	}
	func testNetworkFailureKeepsBaseStopsMicrophoneAndDoesNotComplete() async {
		let audio = FakeDictationAudio()
		let server = FakeDictationServer(update: snapshot(""), finished: snapshot("")); server.failAudio = true
		let model = DictationViewModel(baseDraft: "Original", audio: audio, client: server,
			pause: { try await Task.sleep(nanoseconds: 1_000_000) })
		model.start()
		await until { model.ended }
		XCTAssertFalse(audio.running)
		XCTAssertFalse(model.completed)
		XCTAssertEqual(model.transcript.committed, "Original")
		XCTAssertEqual(server.finishes, 0)
	}
	private func until(_ predicate: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
		for _ in 0..<1000 {
			if predicate() { return }
			try? await Task.sleep(nanoseconds: 1_000_000)
		}
		XCTFail("Dictation state did not arrive", file: file, line: line)
	}
}
private final class FakeDictationAudio: DictationRecording {
	var allowed = true
	var running = false
	var sent = false
	func permission() async -> Bool { allowed }
	func start() throws { running = true }
	func take() throws -> Data {
		if sent { return Data() }; sent = true; return Data(repeating: 0, count: 32)
	}
	func stop() { running = false }
}
private final class FakeDictationServer: DictationServing {
	let update: DictationSnapshot
	let finished: DictationSnapshot
	var starts = 0
	var finishes = 0
	var cancels = 0
	var sequences: [Int] = []
	var failAudio = false
	init(update: DictationSnapshot, finished: DictationSnapshot) { self.update = update; self.finished = finished }
	func quota() async throws -> DictationQuota { update.quota }
	func start() async throws -> DictationSnapshot { starts += 1; return update }
	func audio(id: String, sequence: Int, data: Data) async throws -> DictationSnapshot {
		sequences.append(sequence)
		if failAudio { throw URLError(.networkConnectionLost) }
		return update
	}
	func finish(id: String) async throws -> DictationSnapshot { finishes += 1; return finished }
	func cancel(id: String) async { cancels += 1 }
}
