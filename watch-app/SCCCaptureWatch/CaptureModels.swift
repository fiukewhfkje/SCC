import Foundation

struct QueuedCapture: Codable, Equatable, Identifiable {
	let id: UUID
	let rawText: String
	let capturedAt: Date

	init(id: UUID = UUID(), rawText: String, capturedAt: Date = Date()) {
		self.id = id
		self.rawText = rawText
		self.capturedAt = capturedAt
	}

	var mutationID: String {
		"watch_capture_" + id.uuidString.replacingOccurrences(of: "-", with: "_")
	}
}
struct CaptureRequest: Encodable, Equatable {
	let raw_text: String
	let captured_at: String
	let source: String
	let mutation_id: String

	init(capture: QueuedCapture) {
		raw_text = capture.rawText
		captured_at = ISO8601DateFormatter.sccCapture.string(from: capture.capturedAt)
		source = CaptureConfiguration.source
		mutation_id = capture.mutationID
	}
}

struct CaptureAcknowledgement: Decodable {
	struct Entry: Decodable {
		let id: String?
	}

	let ok: Bool
	let entry: Entry?
}

enum CaptureUploadError: Error, Equatable {
	case unauthorized
	case invalidResponse
	case server(status: Int)
	case network
}

private extension ISO8601DateFormatter {
	static let sccCapture: ISO8601DateFormatter = {
		let formatter = ISO8601DateFormatter()
		formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
		return formatter
	}()
}
