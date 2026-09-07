import SwiftUI
import WatchKit

struct ContentView: View {
	@Environment(\.scenePhase) private var scenePhase
	@StateObject private var model = CaptureViewModel()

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
		}
		.onChange(of: scenePhase) { _, phase in
			if phase == .active {
				model.retryPending()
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
				// Keep the real field underneath for one-tap editing, but paint the
				// multiline preview last so watchOS's single-line field chrome/text
				// cannot appear as a second ellipsis-rendered control.
				ZStack(alignment: .topLeading) {
					TextField("", text: $model.draft, axis: .vertical)
						.frame(maxWidth: .infinity, minHeight: 82, alignment: .topLeading)
						.accessibilityLabel(model.draft.isEmpty ? "Tap to type" : model.draft)
						.accessibilityHint("Opens Watch text input for editing")
					Text(model.draft.isEmpty ? "Tap to type" : model.draft)
						.frame(maxWidth: .infinity, alignment: .topLeading)
						.fixedSize(horizontal: false, vertical: true)
						.lineLimit(nil)
						.multilineTextAlignment(.leading)
						.padding(6)
						.frame(maxWidth: .infinity, minHeight: 82, alignment: .topLeading)
						.background(Color(red: 0.14, green: 0.14, blue: 0.15))
						.allowsHitTesting(false)
				}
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
		guard let controller = WKExtension.shared().visibleInterfaceController else { return }
		controller.presentTextInputController(withSuggestions: nil, allowedInputMode: .plain) { results in
			let value = Self.firstTextResult(from: results)
			guard let value, !value.isEmpty else { return }
			model.saveCredential(value)
		}
	}

	private func presentCaptureInput() {
		guard let controller = WKExtension.shared().visibleInterfaceController else { return }
		controller.presentTextInputController(withSuggestions: nil, allowedInputMode: .plain) { results in
			guard let value = Self.firstTextResult(from: results), !value.isEmpty else { return }
			model.draft = value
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
