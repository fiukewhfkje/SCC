#if os(watchOS)
import AVFoundation
import SwiftUI

struct DictationView: View {
	@Environment(\.dismiss) private var dismiss
	@Environment(\.scenePhase) private var scenePhase
	@StateObject private var model: DictationViewModel
	let commit: (String) -> Void
	init(baseDraft: String, commit: @escaping (String) -> Void) {
		_model = StateObject(wrappedValue: DictationViewModel(baseDraft: baseDraft, audio: DictationAudio())); self.commit = commit
	}
	var body: some View {
		VStack(spacing: 6) {
			HStack {
				Button("Cancel", role: .cancel) { model.cancel(); dismiss() }
				Button("Done") { model.done() }
					.disabled(model.finishing || (!model.listening && !model.ended))
			}.font(.caption)
			ScrollView {
				Text(model.transcript.preview.isEmpty ? "Speak your note" : model.transcript.preview)
					.frame(maxWidth: .infinity, alignment: .leading)
					.fixedSize(horizontal: false, vertical: true)
			}
			Label(model.status, systemImage: model.listening ? "mic.fill" : "mic")
				.font(.caption2).foregroundStyle(.secondary)
		}.padding(.horizontal, 4)
		.onAppear { model.start() }
		.onDisappear { model.cancel() }
		.onChange(of: model.completed) { _, completed in
			if completed { commit(model.transcript.committed); dismiss() }
		}
		.onChange(of: scenePhase) { _, phase in
			if phase == .background { model.cancel(); dismiss() }
		}
		.onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in model.interrupted() }
		.onReceive(NotificationCenter.default.publisher(for: .AVAudioEngineConfigurationChange)) { _ in model.interrupted() }
	}
}
#endif
