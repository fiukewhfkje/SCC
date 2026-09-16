import SwiftUI
import WatchKit

struct ContentView: View {
	@Environment(\.scenePhase) private var scenePhase
	@StateObject private var model = CaptureViewModel()
	@State private var inputUnavailable = false
	@StateObject private var aiQuota = DictationQuotaModel()
	@State private var dictating = false

	var body: some View {
		Group {
			if model.hasCredential {
				captureView
			} else {
				credentialView
			}
		}
		.alert("Text input unavailable", isPresented: $inputUnavailable) {
			Button("OK", role: .cancel) {}
		} message: {
			Text("Close and reopen SCC Capture, then try again.")
		}
		.sheet(isPresented: $dictating, onDismiss: { Task { await aiQuota.refresh() } }) {
			DictationView(baseDraft: model.draft) { model.draft = $0 }
		}
		.task { await aiQuota.refresh() }
		.onAppear {
			model.start()
		}
		.onChange(of: scenePhase) { _, phase in
			if phase == .active {
				model.retryPending(trigger: "activation")
				Task { await aiQuota.refresh() }
			}
		}
	}

	private var captureView: some View {
		ScrollView(.vertical) {
			VStack(alignment: .leading, spacing: 6) {
				HStack {
					Text("SCC Capture").font(.headline)
					Spacer()
					if model.pendingCount > 0 {
						Text("\(model.pendingCount) pending").font(.caption2)
					}
				}
				Button { dictating = true } label: {
					Text(model.draft.isEmpty
						? (aiQuota.canStart ? "Tap to dictate" : "AI dictation unavailable\nUse text input below")
						: model.draft)
						.font(.body)
						.frame(maxWidth: .infinity, alignment: .topLeading)
						.fixedSize(horizontal: false, vertical: true)
						.lineLimit(nil)
						.multilineTextAlignment(.leading)
						.padding(6)
						.frame(maxWidth: .infinity, minHeight: 82, alignment: .topLeading)
				}
				.buttonStyle(.plain)
				.disabled(!aiQuota.canStart)
				.accessibilityHint("Opens AI dictation to add text")
				.frame(maxWidth: .infinity, minHeight: 82, alignment: .topLeading)
				.background(Color(red: 0.14, green: 0.14, blue: 0.15))
				.clipShape(RoundedRectangle(cornerRadius: 8))
				.contentShape(RoundedRectangle(cornerRadius: 8))
				HStack(spacing: 8) {
					// Preserve the actual bound native editor as the hit target.
					// Programmatic focus/WatchKit suggestions previously regressed editing.
					ZStack {
						Image(systemName: "square.and.pencil")
							.allowsHitTesting(false).accessibilityHidden(true)
						TextField("", text: $model.draft, axis: .vertical)
							.foregroundStyle(.clear).tint(.clear)
							.accessibilityLabel("Text Input")
							.accessibilityHint("Opens Watch text input for editing")
					}
					.frame(width: 36, height: 44).clipped()
					.background(.quaternary, in: Capsule())
					Button("Save") {
						model.capture()
					}
					.disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
					Button("Clear") {
						model.draft = ""
					}
					.disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
				}
				Text(model.status.message)
					.font(.caption2)
					.foregroundStyle(model.status == .credentialRejected ? .red : .secondary)
				Text(aiQuota.label).font(.caption2).foregroundStyle(.secondary)
				if model.status == .credentialRejected {
					Button("Update credential") { model.beginCredentialSetup() }
				}
			}
			.padding(.horizontal, 4)
		}
	}

	private var credentialView: some View {
		VStack(alignment: .leading, spacing: 7) {
			Text("SCC Capture").font(.headline)
			Text("One-time setup").font(.caption2)
			Text("Tap Enter credential, then paste on your iPhone.")
				.font(.caption2)
			Button("Enter credential") { presentCredentialInput() }
			Text(model.status.message).font(.caption2).foregroundStyle(.secondary)
		}
		.padding(.horizontal, 4)
	}

	private func presentCredentialInput() {
		guard let controller = WKExtension.shared().visibleInterfaceController else {
			inputUnavailable = true
			return
		}
		controller.presentTextInputController(withSuggestions: nil, allowedInputMode: .plain) { results in
			let value = Self.firstTextResult(from: results)
			guard let value, !value.isEmpty else { return }
			model.saveCredential(value)
		}
	}

	private static func firstTextResult(from results: [Any]?) -> String? {
		results?.compactMap { result -> String? in
			if let string = result as? String { return string }
			if let string = result as? NSString { return String(string) }
			return nil
		}.first
	}
}
