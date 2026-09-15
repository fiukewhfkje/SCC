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

private final class CaptureURLProtocol: URLProtocol {
	static var handler: ((URLRequest) throws -> (Int, Data))?
	override class func canInit(with request: URLRequest) -> Bool { true }
	override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
	override func startLoading() {
		do {
			guard let handler = Self.handler else { throw URLError(.badServerResponse) }
			let (status, data) = try handler(request)
			client?.urlProtocol(
				self,
				didReceive: HTTPURLResponse(
					url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
					headerFields: nil)!,
				cacheStoragePolicy: .notAllowed)
			client?.urlProtocol(self, didLoad: data)
			client?.urlProtocolDidFinishLoading(self)
		} catch { client?.urlProtocol(self, didFailWithError: error) }
	}
	override func stopLoading() {}
}

final class CaptureAPIRegressionTests: XCTestCase {
	private func client() -> CaptureAPIClient {
		let configuration = URLSessionConfiguration.ephemeral
		configuration.protocolClasses = [CaptureURLProtocol.self]
		return CaptureAPIClient(
			endpoint: URL(string: "https://capture.test.invalid/capture")!,
			credential: "fixture-only",
			session: URLSession(configuration: configuration))
	}
	override func tearDown() {
		CaptureURLProtocol.handler = nil
		super.tearDown()
	}

	func testExactModernRequestContract() throws {
		let capture = QueuedCapture(
			rawText: "  calc\nπ 🧪 今晚  ", capturedAt: Date(timeIntervalSince1970: 1000))
		let request = try client().makeRequest(capture)
		XCTAssertEqual(CaptureConfiguration.endpoint.path, "/capture")
		XCTAssertEqual(request.url?.absoluteString, "https://capture.test.invalid/capture")
		XCTAssertEqual(request.httpMethod, "POST")
		XCTAssertTrue(request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-only")
		XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
		let body = try XCTUnwrap(
			JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String])
		XCTAssertEqual(
			body,
			[
				"raw_text": capture.rawText, "captured_at": "1970-01-01T00:16:40.000Z",
				"source": "WATCHOS",
				"mutation_id": capture.mutationID, "timezone": capture.timezone!,
			])
	}

	@MainActor
	func testInitialSaveDispatchesActualURLSessionRequestDespiteImmediateLifecycleTriggers() async throws
	{
		let suite = "SCCCaptureInitialSend.\(UUID().uuidString)"
		let defaults = UserDefaults(suiteName: suite)!
		defer { defaults.removePersistentDomain(forName: suite) }
		let queue = UserDefaultsCaptureQueueStore(defaults: defaults)
		let dispatched = expectation(description: "initial URLSession request dispatched")
		CaptureURLProtocol.handler = { request in
			XCTAssertEqual(request.url?.path, "/capture")
			XCTAssertTrue(
				request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-only")
			dispatched.fulfill()
			return (200, Data(#"{"ok":true,"task":{"task_id":"initial-task"}}"#.utf8))
		}
		let api = client()
		let model = CaptureViewModel(
			queue: queue, credentialStore: APICredentialFixture(), uploaderFactory: { _ in api },
			monitorConnectivity: false)
		model.start()
		model.draft = "instant original"
		model.capture()
		model.retryPending(trigger: "activation")
		model.retryPending(trigger: "connectivity")
		await fulfillment(of: [dispatched], timeout: 2)
		for _ in 0..<10000 {
			if !model.isSyncing && model.pendingCount == 0 { break }
			await Task.yield()
		}
		XCTAssertTrue(try queue.all().isEmpty)
		XCTAssertEqual(model.status, .synced)
		XCTAssertNil(model.nextRetryDelay)
	}

	func testCanonicalAndExplicitLegacyAcknowledgements() async throws {
		for json in [
			#"{"ok":true,"task":{"task_id":"canonical"}}"#,
			#"{"ok":true,"legacy_processed":true,"entry":{"id":"legacy"}}"#,
		] {
			CaptureURLProtocol.handler = { _ in (200, Data(json.utf8)) }
			try await client().upload(QueuedCapture(rawText: "x"))
		}
	}

	func testMalformedAcknowledgementsNeverSucceed() async {
		for json in [
			"not-json", #"{"ok":false,"task":{"task_id":"x"}}"#, #"{"ok":true}"#,
			#"{"ok":true,"task":{"task_id":""}}"#, #"{"ok":true,"task":{"task_id":"  "}}"#,
			#"{"ok":true,"entry":{"id":"unprocessed"}}"#,
		] {
			CaptureURLProtocol.handler = { _ in (200, Data(json.utf8)) }
			do {
				try await client().upload(QueuedCapture(rawText: "x"))
				XCTFail("Invalid acknowledgement accepted")
			} catch { XCTAssertEqual(error as? CaptureUploadError, .invalidResponse) }
		}
	}

	func testHTTPAndTransportFailureCategories() async {
		for (status, expected) in [
			(400, CaptureUploadError.server(status: 400)), (401, .unauthorized),
			(403, .forbidden),
			(500, .server(status: 500)),
		] {
			CaptureURLProtocol.handler = { _ in (status, Data()) }
			do {
				try await client().upload(QueuedCapture(rawText: "x"))
				XCTFail("HTTP failure accepted")
			} catch { XCTAssertEqual(error as? CaptureUploadError, expected) }
		}
		for (code, expected) in [
			(URLError.timedOut, CaptureUploadError.timeout),
			(.notConnectedToInternet, .transport(code: URLError.notConnectedToInternet.rawValue)),
			(.cannotFindHost, .transport(code: URLError.cannotFindHost.rawValue)),
		] {
			CaptureURLProtocol.handler = { _ in throw URLError(code) }
			do {
				try await client().upload(QueuedCapture(rawText: "x"))
				XCTFail("Transport failure accepted")
			} catch { XCTAssertEqual(error as? CaptureUploadError, expected) }
		}
	}

	@MainActor
	func testCommitThenLostAcknowledgementReplaysOneCanonicalCapture() async throws {
		let suite = "SCCCaptureLostAck.\(UUID().uuidString)"
		let defaults = UserDefaults(suiteName: suite)!
		defer { defaults.removePersistentDomain(forName: suite) }
		let queue = UserDefaultsCaptureQueueStore(defaults: defaults)
		let capture = QueuedCapture(rawText: "original\n文本")
		try queue.enqueue(capture)
		var committed: [String: String] = [:]
		var received: [String] = []
		CaptureURLProtocol.handler = { request in
			var data = request.httpBody ?? Data()
			if let stream = request.httpBodyStream {
				stream.open()
				defer { stream.close() }
				var bytes = [UInt8](repeating: 0, count: 4096)
				while stream.hasBytesAvailable {
					let n = stream.read(&bytes, maxLength: bytes.count)
					if n <= 0 { break }
					data.append(contentsOf: bytes.prefix(n))
				}
			}
			let body = try XCTUnwrap(
				JSONSerialization.jsonObject(with: data) as? [String: String])
			let id = try XCTUnwrap(body["mutation_id"])
			received.append(id)
			committed[id] = committed[id] ?? "one-task"
			if received.count == 1 { throw URLError(.networkConnectionLost) }
			return (200, Data(#"{"ok":true,"task":{"task_id":"one-task"}}"#.utf8))
		}
		let api = client()
		let credentials = APICredentialFixture()
		let model = CaptureViewModel(
			queue: queue, credentialStore: credentials, uploaderFactory: { _ in api },
			monitorConnectivity: false)
		await model.syncPending()
		XCTAssertEqual(try queue.all(), [capture])
		await model.syncPending()
		XCTAssertTrue(try queue.all().isEmpty)
		XCTAssertEqual(received, [capture.mutationID, capture.mutationID])
		XCTAssertEqual(committed.count, 1)
	}

	func testLegacyQueueDecodesWithoutChangingIdentity() throws {
		let uuid = UUID()
		let legacy: [String: Any] = ["id": uuid.uuidString, "rawText": "old\n原文", "capturedAt": 0]
		let capture = try JSONDecoder().decode(
			QueuedCapture.self, from: JSONSerialization.data(withJSONObject: legacy))
		XCTAssertEqual(capture.id, uuid)
		XCTAssertEqual(
			capture.mutationID,
			"watch_capture_" + uuid.uuidString.replacingOccurrences(of: "-", with: "_"))
		XCTAssertNil(capture.timezone)
		XCTAssertNil(capture.source)
		XCTAssertEqual(CaptureRequest(capture: capture).source, "apple-watch")
	}
}

private final class APICredentialFixture: CaptureCredentialStoring {
	func read() -> String? { "fixture-only" }
	func save(_ credential: String) throws {}
}
