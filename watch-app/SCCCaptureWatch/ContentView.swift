import SwiftUI
import WatchKit

struct ContentView: View {
	@Environment(\.scenePhase) private var scenePhase
	@StateObject private var model = CaptureViewModel()
	@State private var inputUnavailable = false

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
		.onAppear {
			model.start()
		}
		.onChange(of: scenePhase) { _, phase in
			if phase == .active {
				model.retryPending(trigger: "activation")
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
				// Keep the native editor bound to the draft for one-tap editing, but
				// render the draft separately so watchOS cannot ellipsize the field.
				// The editor is transparent and remains the only hit target; the preview
				// is non-interactive, so the two layers never compete for a tap.
				ZStack(alignment: .topLeading) {
					Text(model.draft.isEmpty ? "Tap to type" : model.draft)
						.font(.body)
						.frame(maxWidth: .infinity, alignment: .topLeading)
						.fixedSize(horizontal: false, vertical: true)
						.lineLimit(nil)
						.multilineTextAlignment(.leading)
						.padding(6)
						.frame(maxWidth: .infinity, minHeight: 82, alignment: .topLeading)
						.allowsHitTesting(false)
						.accessibilityHidden(true)
					TextField("", text: $model.draft, axis: .vertical)
						.frame(maxWidth: .infinity, minHeight: 82, alignment: .topLeading)
						.foregroundStyle(.clear)
						.tint(.clear)
						.accessibilityLabel(model.draft.isEmpty ? "Tap to type" : model.draft)
						.accessibilityHint("Opens Watch text input for editing")
				}
				.frame(maxWidth: .infinity, minHeight: 82, alignment: .topLeading)
				.background(Color(red: 0.14, green: 0.14, blue: 0.15))
				.clipShape(RoundedRectangle(cornerRadius: 8))
				.contentShape(RoundedRectangle(cornerRadius: 8))
				HStack(spacing: 8) {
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
