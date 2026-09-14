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
