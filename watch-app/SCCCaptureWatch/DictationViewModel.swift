import Foundation
import SwiftUI

protocol DictationRecording {
	func permission() async -> Bool
	func start() throws
	func take() throws -> Data
	func stop()
}

@MainActor
final class DictationViewModel: ObservableObject {
	@Published private(set) var transcript: DictationTranscript
	@Published private(set) var status = "Connecting…"
	@Published private(set) var listening = false
	@Published private(set) var finishing = false
	@Published private(set) var ended = false
	@Published private(set) var completed = false
	private let client: DictationServing
	private let audio: DictationRecording
	private var finishTimeout: Task<Void, Never>?
	private var task: Task<Void, Never>?
	private var id: String?
	private var cancelled = false
	private let pause: () async throws -> Void
	init(baseDraft: String, audio: DictationRecording, client: DictationServing = DictationClient(),
		pause: @escaping () async throws -> Void = { try await Task.sleep(nanoseconds: 600_000_000) }) {
		self.pause = pause
		self.audio = audio
		transcript = DictationTranscript(baseDraft: baseDraft); self.client = client
	}
	func start() {
		guard task == nil else { return }
		task = Task {
			do {
				guard await audio.permission() else {
					throw DictationError.unavailable("Microphone access is off. Use text input or enable access in Settings.")
				}
				try Task.checkCancellation()
				let session = try await client.start()
				id = session.id
				if cancelled || Task.isCancelled { await client.cancel(id: session.id); return }
				try audio.start()
				listening = true; status = "Listening…"
				var sequence = 0
				while !Task.isCancelled {
					if !finishing { try await pause() }
					let chunk = try audio.take()
					if !chunk.isEmpty {
						let update = try await client.audio(id: session.id, sequence: sequence, data: chunk)
						try Task.checkCancellation()
						sequence += 1; transcript.update(update)
						if update.state == "finished" || update.state == "failed" {
							finishTimeout?.cancel(); audio.stop(); listening = false; ended = true
							status = update.error ?? update.reason ?? "Review text"
							if finishing && update.error == nil { completed = true }
							finishing = false
							return
						}
					} else if finishing {
						let update = try await client.finish(id: session.id)
						try Task.checkCancellation()
						finishTimeout?.cancel()
						transcript.update(update); ended = true; finishing = false
						status = update.error ?? "Review text"
						completed = update.error == nil
						return
					}
				}
			} catch {
				finishTimeout?.cancel(); audio.stop(); listening = false; finishing = false
				guard !cancelled, !Task.isCancelled else { return }
				transcript.interimText = ""; ended = true
				status = (error as? DictationError)?.localizedDescription ?? "AI connection lost. Review the text or use text input."
				if let id { await client.cancel(id: id) }
			}
		}
	}
	func done() {
		if ended { completed = true; return }
		guard listening, !finishing else { return }
		audio.stop(); listening = false; finishing = true; status = "Finishing…"
		finishTimeout = Task { [weak self] in
			do { try await Task.sleep(nanoseconds: 8_000_000_000) } catch { return }
			self?.interrupted(message: "Final words were not confirmed. Review the text.")
		}
	}
	func cancel() {
		cancelled = true; finishTimeout?.cancel(); audio.stop(); task?.cancel()
		if let id { Task { await client.cancel(id: id) } }
	}
	func interrupted(message: String = "Dictation interrupted. Review the text.") {
		guard listening || finishing else { return }
		finishTimeout?.cancel(); finishing = false
		audio.stop(); listening = false; task?.cancel(); ended = true
		transcript.interimText = ""; status = message
		if let id { Task { await client.cancel(id: id) } }
	}
}
