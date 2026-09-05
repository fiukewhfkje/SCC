import Foundation
import Security

protocol CaptureCredentialStoring {
	func read() -> String?
	func save(_ credential: String) throws
}

enum CaptureCredentialError: Error {
	case keychain(OSStatus)
}

final class KeychainCaptureCredentialStore: CaptureCredentialStoring {
	private let service = "com.scclite.scccapture.watch"
	private let account = "scc-inbox-capture-secret"

	func read() -> String? {
		let query: [String: Any] = [
			kSecClass as String: kSecClassGenericPassword,
			kSecAttrService as String: service,
			kSecAttrAccount as String: account,
			kSecReturnData as String: true,
			kSecMatchLimit as String: kSecMatchLimitOne,
		]
		var item: CFTypeRef?
		guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
			let data = item as? Data
		else { return nil }
		return String(data: data, encoding: .utf8)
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
