import Foundation

protocol CaptureQueueStoring {
	func all() throws -> [QueuedCapture]
	func enqueue(_ capture: QueuedCapture) throws
	func remove(id: UUID) throws
}

enum CaptureQueueError: Error {
	case unreadable
	case notPersisted
}

final class UserDefaultsCaptureQueueStore: CaptureQueueStoring {
	private let defaults: UserDefaults
	private let key = "scc.capture.queue.v1"

	init(defaults: UserDefaults = .standard) {
		self.defaults = defaults
	}

	func all() throws -> [QueuedCapture] {
		guard let data = defaults.data(forKey: key) else { return [] }
		do {
			return try JSONDecoder().decode([QueuedCapture].self, from: data)
		} catch {
			throw CaptureQueueError.unreadable
		}
	}

	func enqueue(_ capture: QueuedCapture) throws {
		var captures = try all()
		if captures.contains(where: { $0.id == capture.id }) { return }
		captures.append(capture)
		try persist(captures)
	}

	func remove(id: UUID) throws {
		let captures = try all().filter { $0.id != id }
		try persist(captures)
	}

	private func persist(_ captures: [QueuedCapture]) throws {
		let data = try JSONEncoder().encode(captures)
		defaults.set(data, forKey: key)
		guard defaults.data(forKey: key) == data else { throw CaptureQueueError.notPersisted }
	}
}
