import Foundation
import Security

protocol CaptureCredentialStoring {
	func read() -> String?
	func readState() -> CaptureCredentialState
	func save(_ credential: String) throws
}

enum CaptureCredentialState: Equatable {
	case available(String)
	case missing
	case temporarilyUnavailable
	case failure(OSStatus)
}

extension CaptureCredentialStoring {
	func readState() -> CaptureCredentialState {
		if let credential = read(), !credential.isEmpty { return .available(credential) }
		return .missing
	}
}

enum CaptureCredentialError: Error {
	case keychain(OSStatus)
}

final class KeychainCaptureCredentialStore: CaptureCredentialStoring {
	private let service = "com.scclite.scccapture.watch"
	private let account = "scc-inbox-capture-secret"

	func read() -> String? {
		if case .available(let value) = readState() { return value }
		return nil
	}

	func readState() -> CaptureCredentialState {
		let query: [String: Any] = [
			kSecClass as String: kSecClassGenericPassword,
			kSecAttrService as String: service,
			kSecAttrAccount as String: account,
			kSecReturnData as String: true,
			kSecMatchLimit as String: kSecMatchLimitOne,
		]
		var item: CFTypeRef?
		let status = SecItemCopyMatching(query as CFDictionary, &item)
		if status == errSecItemNotFound { return .missing }
		if status == errSecInteractionNotAllowed || status == errSecNotAvailable {
			return .temporarilyUnavailable
		}
		guard status == errSecSuccess else { return .failure(status) }
		guard let data = item as? Data, let value = String(data: data, encoding: .utf8),
			!value.isEmpty
		else {
			return .failure(errSecDecode)
		}
		return .available(value)
	}

	func save(_ credential: String) throws {
		let data = Data(credential.utf8)
		let query: [String: Any] = [
			kSecClass as String: kSecClassGenericPassword,
			kSecAttrService as String: service,
			kSecAttrAccount as String: account,
		]
		let attributes: [String: Any] = [
			kSecValueData as String: data,
			kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
		]
		let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
		if updateStatus == errSecSuccess { return }
		if updateStatus != errSecItemNotFound { throw CaptureCredentialError.keychain(updateStatus) }

		var addQuery = query
		attributes.forEach { addQuery[$0.key] = $0.value }
		let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
		guard addStatus == errSecSuccess || addStatus == errSecDuplicateItem else {
			throw CaptureCredentialError.keychain(addStatus)
		}
		if addStatus == errSecDuplicateItem {
			let retryStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
			guard retryStatus == errSecSuccess else {
				throw CaptureCredentialError.keychain(retryStatus)
			}
		}
	}
}
