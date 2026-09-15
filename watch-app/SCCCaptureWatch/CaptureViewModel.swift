import Foundation
import Network
import OSLog
import SwiftUI

enum CaptureStatus: Equatable {
	case ready
	case emptyCapture
	case credentialUnavailable
	case credentialReadFailed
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
			case .credentialUnavailable: return "Captured · unlock to sync"
			case .credentialReadFailed: return "Captured · credential unavailable; will retry"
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
	private static let logger = Logger(
		subsystem: "com.scclite.scccapture.watch", category: "delivery")
	@Published var draft = ""
	@Published var credentialInput = ""
	@Published private(set) var status: CaptureStatus {
		didSet {
			if status != .synced {
				readyTask?.cancel()
				readyTask = nil
			}
		}
	}
	@Published private(set) var pendingCount = 0
	@Published private(set) var hasCredential: Bool
	@Published private(set) var isSyncing = false

	private let queue: CaptureQueueStoring
	private let credentialStore: CaptureCredentialStoring
	private let endpoint: URL
	private let uploaderFactory: (String) -> CaptureUploading
	private var syncTask: Task<Void, Never>?
	private var retryTask: Task<Void, Never>?
	private var readyTask: Task<Void, Never>?
	private let statusSleep: (UInt64) async throws -> Void
	private var anotherPassRequested = false
	private var failures = 0
	private var attempts: [UUID: Int] = [:]
	private let sleep: (UInt64) async throws -> Void
	private let monitorConnectivity: Bool
	@Published private(set) var nextRetryDelay: TimeInterval?
	@Published private(set) var diagnostics: [CaptureAttemptDiagnostic] = []
	private var connectivityMonitor: NWPathMonitor?
	private var started = false

	init(
		queue: CaptureQueueStoring = UserDefaultsCaptureQueueStore(),
		credentialStore: CaptureCredentialStoring = KeychainCaptureCredentialStore(),
		endpoint: URL = CaptureConfiguration.endpoint,
		uploaderFactory: ((String) -> CaptureUploading)? = nil,
		monitorConnectivity: Bool = true,
		bootstrapCredential: String? = nil,
		statusSleep: @escaping (UInt64) async throws -> Void = {
			try await Task.sleep(nanoseconds: $0)
		},
		sleep: @escaping (UInt64) async throws -> Void = { try await Task.sleep(nanoseconds: $0) },
	) {
		self.queue = queue
		self.credentialStore = credentialStore
		self.endpoint = endpoint
		self.sleep = sleep
		self.statusSleep = statusSleep
		self.monitorConnectivity = monitorConnectivity
		var credentialState = credentialStore.readState()
		var effectiveCredential: String?
		if case .available(let value) = credentialState { effectiveCredential = value }
		#if DEBUG
		// A one-time device launch can bootstrap the credential without routing it
		// through Watch text input. The environment value is never logged or stored
		// outside the Watch Keychain.
		if credentialState == .missing,
			let bootstrapCredential =
				(bootstrapCredential
				?? ProcessInfo.processInfo.environment["SCC_CAPTURE_SECRET"])?
				.trimmingCharacters(in: .whitespacesAndNewlines),
			!bootstrapCredential.isEmpty
		{
			do {
				try credentialStore.save(bootstrapCredential)
				effectiveCredential = bootstrapCredential
				credentialState = .available(bootstrapCredential)
			} catch {
				// Fall back to any already-persisted credential.
			}
		}
		#endif
		let storedCredentialAvailable = !(effectiveCredential?.isEmpty ?? true)
		self.hasCredential = credentialState != .missing
		self.status =
			storedCredentialAvailable
			? .ready
			: credentialState == .temporarilyUnavailable
				? .credentialUnavailable
				: credentialState == .missing ? .credentialRequired : .credentialReadFailed
		self.uploaderFactory =
			uploaderFactory ?? { credential in
				CaptureAPIClient(endpoint: endpoint, credential: credential)
			}
	}

	func start() {
		guard !started else { return }
		started = true
		refreshPending()
		if monitorConnectivity { startConnectivityMonitoring() }
		retryPending(trigger: "start")
	}

	func capture() {
		guard !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
			status = .emptyCapture
			return
		}
		let capture = QueuedCapture(rawText: draft, capturedAt: Date())
		do {
			try queue.enqueue(capture)
			recordAttempt(
				capture, trigger: "capture", credential: "not-read", before: pendingCount,
				outcome: "durably-queued", httpStatus: nil)
			draft = ""
			refreshPending()
			status = .captured
			retryPending(trigger: "capture")
		} catch {
			status = .localSaveFailed
		}
	}

	func saveCredential() {
		let value = credentialInput.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !value.isEmpty else { return }
		do {
			try credentialStore.save(value)
			hasCredential = true
			credentialInput = ""
			status = pendingCount > 0 ? .captured : .ready
			retryPending(trigger: "credential-saved")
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
		hasCredential = false
		status = .credentialRequired
	}

	func retryPending(trigger: String = "explicit-or-activation") {
		guard started else { return }
		// Only cancel a sleeping timer. Never cancel the owner of an active upload.
		retryTask?.cancel()
		retryTask = nil
		nextRetryDelay = nil
		anotherPassRequested = true
		guard syncTask == nil, !isSyncing else { return }
		syncTask = Task { [weak self] in
			await self?.syncPending(trigger: trigger)
		}
	}

	func syncPending(trigger: String = "direct") async {
		guard !isSyncing else {
			anotherPassRequested = true
			return
		}
		isSyncing = true
		var failed = false
		defer {
			isSyncing = false
			syncTask = nil
			refreshPending()
			// Even unreadable queue state gets a future read, rather than being
			// mistaken for an empty queue. Relaunch/start also always retries.
			if pendingCount > 0 || status == .localSaveFailed {
				if failed { failures = min(failures + 1, 7) }
				scheduleRetry(after: failed ? min(300, 5 * pow(2, Double(failures - 1))) : 1)
			} else {
				failures = 0
				retryTask?.cancel()
				retryTask = nil
				nextRetryDelay = nil
			}
		}

		repeat {
			anotherPassRequested = false
			do {
				let pending = try queue.all()
				pendingCount = pending.count
				guard !pending.isEmpty else { return }
				let credentialState = credentialStore.readState()
				guard case .available(let credential) = credentialState else {
					hasCredential = credentialState != .missing
					status =
						credentialState == .missing
						? .credentialRequired
						: credentialState == .temporarilyUnavailable
							? .credentialUnavailable : .credentialReadFailed
					failed = true
					for capture in pending.prefix(1) {
						recordAttempt(
							capture, trigger: trigger,
							credential: credentialState == .missing
								? "missing" : "unavailable",
							before: pending.count, outcome: "credential-read",
							httpStatus: nil)
					}
					return
				}
				hasCredential = true
				status = .syncing
				for capture in pending {
					let before = try queue.all().count
					attempts[capture.id, default: 0] += 1
					recordAttempt(
						capture, trigger: trigger, credential: "available",
						before: before,
						outcome: "upload-started", httpStatus: nil)
					do {
						try await uploaderFactory(credential).upload(capture)
						// The API client validates a canonical/explicit legacy acknowledgement.
						try queue.remove(id: capture.id)
						recordAttempt(
							capture, trigger: trigger, credential: "available",
							before: before,
							outcome: "acknowledged", httpStatus: nil)
						attempts.removeValue(forKey: capture.id)
						failures = 0
					} catch {
						failed = true
						let uploadError = error as? CaptureUploadError
						if let uploadError {
							handleUploadFailure(uploadError)
						} else {
							status =
								error is CaptureQueueError
								? .localSaveFailed : .waitingToSync
						}
						let diagnostic = failureDiagnostic(uploadError)
						recordAttempt(
							capture, trigger: trigger, credential: "available",
							before: before,
							outcome: diagnostic.0, httpStatus: diagnostic.1)
						return
					}
				}
				refreshPending()
				status = pendingCount == 0 ? .synced : .waitingToSync
				if status == .synced { scheduleReadyStatus() }
			} catch {
				status = .localSaveFailed
				failed = true
				return
			}
		} while anotherPassRequested || pendingCount > 0
	}

	private func scheduleReadyStatus() {
		readyTask?.cancel()
		let sleeper = statusSleep
		readyTask = Task { [weak self] in
			do { try await sleeper(10_000_000_000) } catch { return }
			guard !Task.isCancelled, let self, self.status == .synced,
				!self.isSyncing, (try? self.queue.all().isEmpty) == true
			else { return }
			self.status = .ready
		}
	}

	private func scheduleRetry(after seconds: TimeInterval) {
		guard started else { return }
		let delay = status == .credentialRejected || status == .credentialRequired ? 300 : seconds
		retryTask?.cancel()
		nextRetryDelay = delay
		let sleeper = sleep
		retryTask = Task { [weak self] in
			do { try await sleeper(UInt64(delay * 1_000_000_000)) } catch { return }
			guard !Task.isCancelled else { return }
			self?.retryTask = nil
			self?.retryPending(trigger: "automatic-backoff")
		}
	}

	private func failureDiagnostic(_ error: CaptureUploadError?) -> (String, Int?) {
		switch error {
			case .unauthorized: return ("credential-rejected", 401)
			case .forbidden: return ("credential-rejected", 403)
			case .server(let status): return ("http-error", status)
			case .invalidResponse: return ("invalid-acknowledgement", nil)
			case .timeout: return ("timeout", nil)
			case .transport(let code): return ("transport-\(code)", nil)
			case .network: return ("network", nil)
			case nil: return ("local-queue-or-cancellation", nil)
		}
	}

	private func recordAttempt(
		_ capture: QueuedCapture, trigger: String, credential: String, before: Int, outcome: String,
		httpStatus: Int?
	) {
		diagnostics.append(
			CaptureAttemptDiagnostic(
				mutationID: capture.mutationID, attempt: attempts[capture.id, default: 0],
				timestamp: Date(), trigger: trigger,
				destination: "\(endpoint.host ?? "")\(endpoint.path)",
				credentialState: credential, queueBefore: before,
				queueAfter: (try? queue.all().count) ?? before, outcome: outcome,
				httpStatus: httpStatus))
		Self.logger.debug(
			"capture=\(capture.mutationID, privacy: .public) attempt=\(self.attempts[capture.id, default: 0]) trigger=\(trigger, privacy: .public) outcome=\(outcome, privacy: .public) http=\(httpStatus ?? 0) queue=\(before)->\((try? self.queue.all().count) ?? before)"
		)
		if diagnostics.count > 40 { diagnostics.removeFirst(diagnostics.count - 40) }
	}

	deinit {
		readyTask?.cancel()
		syncTask?.cancel()
		retryTask?.cancel()
		connectivityMonitor?.cancel()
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
			case .unauthorized, .forbidden:
				status = .credentialRejected
			case .invalidResponse, .server, .network, .timeout, .transport:
				status = .waitingToSync
		}
		refreshPending()
	}

	private func startConnectivityMonitoring() {
		let monitor = NWPathMonitor()
		monitor.pathUpdateHandler = { [weak self] path in
			guard path.status == .satisfied else { return }
			Task { @MainActor [weak self] in
				self?.retryPending(trigger: "connectivity")
			}
		}
		monitor.start(queue: DispatchQueue(label: "com.scclite.scccapture.watch.connectivity"))
		connectivityMonitor = monitor
	}
}
