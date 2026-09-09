import Foundation

struct QueuedCapture: Codable, Equatable, Identifiable {
	let id: UUID
	let rawText: String
	let capturedAt: Date
	let timezone: String?
 let source: String?

	init(id: UUID = UUID(), rawText: String, capturedAt: Date = Date()) {
		self.id = id
		self.rawText = rawText
		self.capturedAt = capturedAt
		self.timezone = TimeZone.current.identifier
 self.source = CaptureConfiguration.source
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
	let timezone: String?

	init(capture: QueuedCapture) {
		raw_text = capture.rawText
		captured_at = ISO8601DateFormatter.sccCapture.string(from: capture.capturedAt)
		source = capture.source ?? "apple-watch"
		mutation_id = capture.mutationID
		timezone = capture.timezone
	}
}

struct CaptureAcknowledgement: Decodable {
	struct Task: Decodable {
		let task_id: String?
	}

	let ok: Bool
	let task: Task?
 struct LegacyEntry: Decodable { let id: String? }
 let entry: LegacyEntry?
 let legacy_processed: Bool?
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
