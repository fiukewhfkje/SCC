import Foundation
import Network
import SwiftUI

enum CaptureStatus: Equatable {
	case ready
	case emptyCapture
	case credentialRequired
	case captured
	case syncing
	case synced
	case waitingToSync
	case credentialRejected
	case localSaveFailed

	var message: String {
		switch self {
		case .ready: return "Ready"
		case .emptyCapture: return "Enter something to capture"
		case .credentialRequired: return "Enter the capture credential once"
		case .captured: return "Captured"
		case .syncing: return "Captured · syncing"
		case .synced: return "Captured · synced"
		case .waitingToSync: return "Captured · waiting to sync"
		case .credentialRejected: return "Captured · credential rejected"
		case .localSaveFailed: return "Could not save locally — try again"
		}
	}
}

@MainActor
final class CaptureViewModel: ObservableObject {
	@Published var draft = ""
	@Published var credentialInput = ""
	@Published private(set) var status: CaptureStatus
	@Published private(set) var pendingCount = 0
	@Published private(set) var hasCredential: Bool
	@Published private(set) var isSyncing = false

	private let queue: CaptureQueueStoring
	private let credentialStore: CaptureCredentialStoring
	private let endpoint: URL
	private let uploaderFactory: (String) -> CaptureUploading
	private var savedCredential: String?
	private var syncTask: Task<Void, Never>?
	private var connectivityMonitor: NWPathMonitor?
	private var started = false

	init(
		queue: CaptureQueueStoring = UserDefaultsCaptureQueueStore(),
		credentialStore: CaptureCredentialStoring = KeychainCaptureCredentialStore(),
		endpoint: URL = CaptureConfiguration.endpoint,
		uploaderFactory: ((String) -> CaptureUploading)? = nil,
	) {
		self.queue = queue
		self.credentialStore = credentialStore
		self.endpoint = endpoint
		var effectiveCredential = credentialStore.read()
#if DEBUG
		// A one-time device launch can bootstrap the credential without routing it
		// through Watch text input. The environment value is never logged or stored
		// outside the Watch Keychain.
		if let bootstrapCredential = ProcessInfo.processInfo.environment["SCC_CAPTURE_SECRET"]?
			.trimmingCharacters(in: .whitespacesAndNewlines),
			!bootstrapCredential.isEmpty {
			do {
				try credentialStore.save(bootstrapCredential)
				effectiveCredential = bootstrapCredential
			} catch {
				// Fall back to any already-persisted credential.
			}
		}
#endif
		let storedCredentialAvailable = !(effectiveCredential?.isEmpty ?? true)
		self.savedCredential = effectiveCredential
		self.hasCredential = storedCredentialAvailable
		self.status = storedCredentialAvailable ? .ready : .credentialRequired
		self.uploaderFactory = uploaderFactory ?? { credential in
			CaptureAPIClient(endpoint: endpoint, credential: credential)
		}
	}

	func start() {
		guard !started else { return }
		started = true
		refreshPending()
		startConnectivityMonitoring()
		retryPending()
	}

	func capture() {
		guard !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
			status = .emptyCapture
			return
		}
		let capture = QueuedCapture(rawText: draft, capturedAt: Date())
		do {
			try queue.enqueue(capture)
			draft = ""
			refreshPending()
			status = .captured
			retryPending()
		} catch {
			status = .localSaveFailed
		}
	}

	func saveCredential() {
		let value = credentialInput.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !value.isEmpty else { return }
		do {
			try credentialStore.save(value)
			savedCredential = value
			hasCredential = true
			credentialInput = ""
			status = pendingCount > 0 ? .captured : .ready
			retryPending()
		} catch {
			status = .credentialRequired
		}
	}

	func saveCredential(_ input: String) {
		credentialInput = input
		saveCredential()
	}

	func beginCredentialSetup() {
		credentialInput = ""
		savedCredential = nil
		hasCredential = false
		status = .credentialRequired
	}

	func retryPending() {
		guard started else { return }
		syncTask?.cancel()
		syncTask = Task { [weak self] in
			await self?.syncPending()
		}
	}

	func syncPending() async {
		guard !isSyncing else { return }
		refreshPending()
		guard pendingCount > 0 else { return }
		guard let credential = savedCredential, !credential.isEmpty else { return }

		isSyncing = true
		status = .syncing
		var retryAfterCurrentRun = false
		defer {
			isSyncing = false
			if retryAfterCurrentRun { retryPending() }
		}

		do {
			let pending = try queue.all()
			for capture in pending {
				do {
					try await uploaderFactory(credential).upload(capture)
					// Remove only after a 2xx acknowledgement with a confirmed entry ID.
					try queue.remove(id: capture.id)
				} catch let error as CaptureUploadError {
					handleUploadFailure(error)
					return
				} catch {
					status = .waitingToSync
					return
				}
			}
			refreshPending()
			if pendingCount == 0 {
				status = .synced
			} else {
				status = .waitingToSync
				retryAfterCurrentRun = true
			}
		} catch {
			status = .waitingToSync
		}
	}

	private func refreshPending() {
		do {
			pendingCount = try queue.all().count
		} catch {
			pendingCount = 0
			status = .localSaveFailed
		}
	}

	private func handleUploadFailure(_ error: CaptureUploadError) {
		switch error {
		case .unauthorized:
			status = .credentialRejected
		case .invalidResponse, .server, .network:
			status = .waitingToSync
		}
		refreshPending()
	}

	private func startConnectivityMonitoring() {
		let monitor = NWPathMonitor()
		monitor.pathUpdateHandler = { [weak self] path in
			guard path.status == .satisfied else { return }
			Task { @MainActor [weak self] in
				await self?.syncPending()
			}
		}
		monitor.start(queue: DispatchQueue(label: "com.scclite.scccapture.watch.connectivity"))
		connectivityMonitor = monitor
	}
}
