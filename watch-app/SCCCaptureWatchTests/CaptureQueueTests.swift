import XCTest
@testable import SCCCaptureWatch

final class CaptureQueueTests: XCTestCase {
	func testQueuePersistsOneWordCaptureAndPreservesExactText() throws {
		let suiteName = "SCCCaptureWatchTests.\(UUID().uuidString)"
		let defaults = UserDefaults(suiteName: suiteName)!
		defer { defaults.removePersistentDomain(forName: suiteName) }
		let first = UserDefaultsCaptureQueueStore(defaults: defaults)
		let raw = " quiz "
		let capture = QueuedCapture(rawText: raw, capturedAt: Date(timeIntervalSince1970: 1_000))

		try first.enqueue(capture)
		let reopened = UserDefaultsCaptureQueueStore(defaults: defaults)
		XCTAssertEqual(try reopened.all(), [capture])
		XCTAssertEqual(try reopened.all().first?.rawText, raw)
	}

	func testRemovingAfterAcknowledgementLeavesQueueEmpty() throws {
		let suiteName = "SCCCaptureWatchTests.\(UUID().uuidString)"
		let defaults = UserDefaults(suiteName: suiteName)!
		defer { defaults.removePersistentDomain(forName: suiteName) }
		let store = UserDefaultsCaptureQueueStore(defaults: defaults)
		let capture = QueuedCapture(rawText: "x")

		try store.enqueue(capture)
		try store.remove(id: capture.id)
		XCTAssertTrue(try store.all().isEmpty)
	}
}
