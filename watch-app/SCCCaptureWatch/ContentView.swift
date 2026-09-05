import SwiftUI

struct ContentView: View {
	@Environment(\.scenePhase) private var scenePhase
	@StateObject private var model = CaptureViewModel()
	@FocusState private var captureFocused: Bool

	var body: some View {
		Group {
			if model.hasCredential {
				captureView
			} else {
				credentialView
			}
		}
		.onAppear {
			model.start()
			if model.hasCredential { captureFocused = true }
		}
		.onChange(of: scenePhase) { _, phase in
			if phase == .active {
				model.retryPending()
				if model.hasCredential { captureFocused = true }
			}
		}
	}

	private var captureView: some View {
		VStack(alignment: .leading, spacing: 6) {
			HStack {
				Text("SCC Capture").font(.headline)
				Spacer()
				if model.pendingCount > 0 {
					Text("\(model.pendingCount) pending").font(.caption2)
				}
			}
			TextField("1–3 words", text: $model.draft)
				.focused($captureFocused)
				.onSubmit { model.capture(); captureFocused = true }
			Button("Save") {
				model.capture()
				captureFocused = true
			}
			.disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
			Text(model.status.message)
				.font(.caption2)
				.foregroundStyle(model.status == .credentialRejected ? .red : .secondary)
			if model.status == .credentialRejected {
				Button("Update credential") { model.beginCredentialSetup() }
			}
		}
		.padding(.horizontal, 4)
	}

	private var credentialView: some View {
		VStack(alignment: .leading, spacing: 7) {
			Text("SCC Capture").font(.headline)
			Text("One-time setup").font(.caption2)
			SecureField("Capture credential", text: $model.credentialInput)
			Button("Save credential") { model.saveCredential() }
				.disabled(model.credentialInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
			Text(model.status.message).font(.caption2).foregroundStyle(.secondary)
		}
		.padding(.horizontal, 4)
	}
}
