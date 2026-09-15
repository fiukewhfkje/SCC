import Foundation
import OSLog

protocol CaptureUploading {
	func upload(_ capture: QueuedCapture) async throws
}

struct CaptureAPIClient: CaptureUploading {
	private static let logger = Logger(
		subsystem: "com.scclite.scccapture.watch", category: "transport")
	let endpoint: URL
	let credential: String
	let session: URLSession

	init(endpoint: URL, credential: String, session: URLSession = CaptureAPIClient.deliverySession) {
		self.endpoint = endpoint
		self.credential = credential
		self.session = session
	}

	// Connectivity waiting is bounded by the resource timeout; the durable queue
	// and model retry own recovery after suspension or a transport failure.
	static let deliverySession: URLSession = {
		let configuration = URLSessionConfiguration.ephemeral
		configuration.waitsForConnectivity = true
		configuration.timeoutIntervalForRequest = 30
		configuration.timeoutIntervalForResource = 60
		return URLSession(configuration: configuration)
	}()

	func makeRequest(_ capture: QueuedCapture) throws -> URLRequest {
		var request = URLRequest(url: endpoint)
		request.httpMethod = "POST"
		request.timeoutInterval = 30
		request.setValue("application/json", forHTTPHeaderField: "Content-Type")
		request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
		request.httpBody = try JSONEncoder().encode(CaptureRequest(capture: capture))

		return request
	}

	func upload(_ capture: QueuedCapture) async throws {
		let request = try makeRequest(capture)
		do {
			let (data, response) = try await session.data(for: request)
			guard let http = response as? HTTPURLResponse else {
				throw CaptureUploadError.invalidResponse
			}
			Self.logger.debug(
				"capture=\(capture.mutationID, privacy: .public) response-http=\(http.statusCode)"
			)
			if http.statusCode == 401 { throw CaptureUploadError.unauthorized }
			if http.statusCode == 403 { throw CaptureUploadError.forbidden }
			guard (200...299).contains(http.statusCode) else {
				throw CaptureUploadError.server(status: http.statusCode)
			}
			let acknowledgement = try JSONDecoder().decode(
				CaptureAcknowledgement.self, from: data)
			let id =
				acknowledgement.task?.task_id
				?? (acknowledgement.legacy_processed == true
					? acknowledgement.entry?.id : nil)
			guard acknowledgement.ok, let id,
				!id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			else {
				throw CaptureUploadError.invalidResponse
			}
		} catch let error as CaptureUploadError {
			throw error
		} catch is DecodingError {
			throw CaptureUploadError.invalidResponse
		} catch let error as URLError {
			if error.code == .timedOut { throw CaptureUploadError.timeout }
			throw CaptureUploadError.transport(code: error.errorCode)
		} catch {
			throw CaptureUploadError.network
		}
	}
}
