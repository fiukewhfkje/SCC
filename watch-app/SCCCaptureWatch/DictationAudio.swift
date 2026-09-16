#if os(watchOS)
import AVFoundation
import Foundation

// Bounded memory only. Conversion happens on the tap, not the main actor.
final class DictationAudio: DictationRecording {
	private let engine = AVAudioEngine()
	private let lock = NSLock()
	private var pending = Data()
	private var failure = false
	private var installed = false
	private var active = false
	func permission() async -> Bool {
		await withCheckedContinuation { continuation in
			AVAudioApplication.requestRecordPermission { continuation.resume(returning: $0) }
		}
	}
	func start() throws {
		let session = AVAudioSession.sharedInstance()
		try session.setCategory(.record, mode: .measurement)
		try session.setActive(true)
		active = true
		do {
			let input = engine.inputNode
			let format = input.outputFormat(forBus: 0)
			guard format.sampleRate > 0, format.channelCount > 0,
				let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
				let converter = AVAudioConverter(from: format, to: target)
			else { throw DictationError.unavailable("Microphone unavailable. Use text input.") }
			input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
				guard let self else { return }
				let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 16_000 / format.sampleRate) + 32)
				guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
				var supplied = false
				var error: NSError?
				let status = converter.convert(to: output, error: &error) { _, state in
					if supplied { state.pointee = .noDataNow; return nil }
					supplied = true; state.pointee = .haveData; return buffer
				}
				self.lock.lock()
				defer { self.lock.unlock() }
				if error != nil || status == .error { self.failure = true; return }
				guard let samples = output.int16ChannelData?[0] else { return }
				let count = Int(output.frameLength) * 2
				if self.pending.count + count > 128_000 { self.failure = true; return }
				self.pending.append(UnsafeRawPointer(samples).assumingMemoryBound(to: UInt8.self), count: count)
			}
			installed = true
			engine.prepare()
			try engine.start()
		} catch { stop(); throw error }
	}
	func take() throws -> Data {
		lock.lock(); defer { lock.unlock() }
		if failure { throw DictationError.unavailable("Audio could not keep up. Review the text and try again.") }
		let result = Data(pending.prefix(32_000))
		pending.removeFirst(result.count)
		return result
	}
	func stop() {
		engine.stop()
		if installed { engine.inputNode.removeTap(onBus: 0); installed = false }
		if active { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation); active = false }
	}
	deinit { stop() }
}
#endif
