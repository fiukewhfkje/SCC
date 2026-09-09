import Foundation

protocol CaptureUploading {
	func upload(_ capture: QueuedCapture) async throws
}

struct CaptureAPIClient: CaptureUploading {
	let endpoint: URL
	let credential: String
	let session: URLSession

	init(endpoint: URL, credential: String, session: URLSession = .shared) {
		self.endpoint = endpoint
		self.credential = credential
		self.session = session
	}

	func upload(_ capture: QueuedCapture) async throws {
		var request = URLRequest(url: endpoint)
		request.httpMethod = "POST"
		request.timeoutInterval = 15
		request.setValue("application/json", forHTTPHeaderField: "Content-Type")
		request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
		request.httpBody = try JSONEncoder().encode(CaptureRequest(capture: capture))

		do {
			let (data, response) = try await session.data(for: request)
			guard let http = response as? HTTPURLResponse else {
				throw CaptureUploadError.invalidResponse
			}
			if http.statusCode == 401 || http.statusCode == 403 {
				throw CaptureUploadError.unauthorized
			}
			guard (200...299).contains(http.statusCode) else {
				throw CaptureUploadError.server(status: http.statusCode)
			}
			let acknowledgement = try JSONDecoder().decode(CaptureAcknowledgement.self, from: data)
			let id = acknowledgement.task?.task_id ?? (acknowledgement.legacy_processed == true ? acknowledgement.entry?.id : nil)
 guard acknowledgement.ok, let id, !id.isEmpty else {
				throw CaptureUploadError.invalidResponse
			}
		} catch let error as CaptureUploadError {
			throw error
		} catch {
			throw CaptureUploadError.network
		}
	}
}
