import Foundation
import SwiftUI

struct DictationQuota: Decodable, Equatable {
	let day: String
	let percent: Double
	let canStart: Bool
	let resetAt: String
}
struct DictationSnapshot: Decodable {
	let id: String
	let sequence: Int
	let finalText: String
	let interimText: String
	let state: String
	let error: String?
	let reason: String?
	let quota: DictationQuota
}
// Provisional until Done; the sole draft remains CaptureViewModel.draft.
struct DictationTranscript {
	let baseDraft: String
	var finalText = ""
	var interimText = ""
	var committed: String { Self.join(baseDraft, finalText) }
	var preview: String { Self.join(committed, interimText) }
	static func join(_ left: String, _ right: String) -> String {
		guard !right.isEmpty else { return left }
		guard !left.isEmpty else { return right }
		let noSpace = left.last!.isWhitespace || right.first!.isWhitespace || ",.;:!?".contains(right.first!)
		return left + (noSpace ? "" : " ") + right
	}
	mutating func update(_ snapshot: DictationSnapshot) {
		// Absolute snapshots replace both portions, including revised interims.
		finalText = snapshot.finalText
		interimText = snapshot.interimText
	}
}
enum DictationError: LocalizedError {
	case unavailable(String)
	var errorDescription: String? {
		switch self { case .unavailable(let message): return message }
	}
}
protocol DictationServing {
	func quota() async throws -> DictationQuota
	func start() async throws -> DictationSnapshot
	func audio(id: String, sequence: Int, data: Data) async throws -> DictationSnapshot
	func finish(id: String) async throws -> DictationSnapshot
	func cancel(id: String) async
}
struct DictationClient: DictationServing {
	let credentialStore: CaptureCredentialStoring
	let session: URLSession
	let endpoint: URL
	init(credentialStore: CaptureCredentialStoring = KeychainCaptureCredentialStore(),
		session: URLSession = DictationClient.networkSession,
		endpoint: URL = CaptureConfiguration.endpoint.deletingLastPathComponent().appendingPathComponent("dictation")) {
		self.credentialStore = credentialStore; self.session = session; self.endpoint = endpoint
	}
	static let networkSession: URLSession = {
		let config = URLSessionConfiguration.ephemeral
		config.timeoutIntervalForRequest = 12
		config.timeoutIntervalForResource = 15
		config.urlCache = nil
		return URLSession(configuration: config)
	}()
	private func request<T: Decodable>(_ action: String, id: String? = nil,
		sequence: Int? = nil, data: Data? = nil, method: String = "POST") async throws -> T {
		guard case .available(let credential) = credentialStore.readState() else {
			throw DictationError.unavailable("Unlock to use AI dictation. Text input is still available.")
		}
		var components = URLComponents(url: endpoint.appendingPathComponent(action), resolvingAgainstBaseURL: false)!
		var query: [URLQueryItem] = []
		if let id { query.append(URLQueryItem(name: "id", value: id)) }
		if let sequence { query.append(URLQueryItem(name: "seq", value: String(sequence))) }
		components.queryItems = query.isEmpty ? nil : query
		var request = URLRequest(url: components.url!)
		request.httpMethod = method
		request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
		request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
		request.httpBody = data
		let (body, response) = try await session.data(for: request)
		guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
			let message = (try? JSONDecoder().decode(DictationFailure.self, from: body).error)
			throw DictationError.unavailable(message ?? "AI unavailable. Use text input or try again.")
		}
		return try JSONDecoder().decode(T.self, from: body)
	}
	func quota() async throws -> DictationQuota { try await request("quota", method: "GET") }
	func start() async throws -> DictationSnapshot { try await request("start") }
	func audio(id: String, sequence: Int, data: Data) async throws -> DictationSnapshot {
		try await request("audio", id: id, sequence: sequence, data: data)
	}
	func finish(id: String) async throws -> DictationSnapshot { try await request("finish", id: id) }
	func cancel(id: String) async { let _: DictationSnapshot? = try? await request("cancel", id: id) }
}
private struct DictationFailure: Decodable { let error: String }
@MainActor
final class DictationQuotaModel: ObservableObject {
	@Published private(set) var quota: DictationQuota?
	private var refreshing = false
	private let client: DictationServing
	init(client: DictationServing = DictationClient()) { self.client = client }
	var canStart: Bool {
		guard let quota else { return true }
		if let reset = ISO8601DateFormatter().date(from: quota.resetAt), reset <= Date() { return true }
		return quota.canStart
	}
	var label: String { quota.map { "AI Quota \(Int($0.percent.rounded()))%" } ?? "AI Quota —" }
	func refresh() async {
		guard !refreshing else { return }
		refreshing = true
		defer { refreshing = false }
		do { quota = try await client.quota() } catch { quota = nil }
	}
}
