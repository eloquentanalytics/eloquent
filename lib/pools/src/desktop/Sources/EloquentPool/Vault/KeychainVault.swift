import Foundation
import Security

public enum KeychainError: Error, Sendable {
    case writeFailed(OSStatus)
    case readFailed(OSStatus)
    case deleteFailed(OSStatus)
    case decodeFailed
    case notFound
}

/// Thin, opinionated wrapper over the Security framework for the
/// kinds of secrets this app stores: the OAuth session, specialist
/// API keys (one per enrollment), hosted-relay vendor keys, and the
/// App Attest key id.
///
/// Every item is `kSecAttrAccessibleWhenUnlocked` — readable only
/// while the Mac is unlocked. The polling daemon runs in the user's
/// login session, so items are not visible across user sessions or
/// before login. See spec `desktop-app.md` §13.8.
public struct KeychainVault: Sendable {
    public let service: String
    public let accessGroup: String?

    public init(
        service: String = "com.eloquentanalytics.pool",
        accessGroup: String? = nil
    ) {
        self.service = service
        self.accessGroup = accessGroup
    }

    public func write(account: String, value: String) throws {
        guard let data = value.data(using: .utf8) else {
            throw KeychainError.decodeFailed
        }

        // Delete first so that `add` is idempotent — Keychain `update`
        // is more brittle than delete+add for this workload.
        _ = try? delete(account: account)

        var attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlocked
        ]
        if let accessGroup {
            attributes[kSecAttrAccessGroup as String] = accessGroup
        }

        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw KeychainError.writeFailed(status)
        }
    }

    public func read(account: String) throws -> String {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        if let accessGroup {
            query[kSecAttrAccessGroup as String] = accessGroup
        }

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess else {
            if status == errSecItemNotFound {
                throw KeychainError.notFound
            }
            throw KeychainError.readFailed(status)
        }
        guard let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else {
            throw KeychainError.decodeFailed
        }
        return value
    }

    public func delete(account: String) throws {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        if let accessGroup {
            query[kSecAttrAccessGroup as String] = accessGroup
        }

        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError.deleteFailed(status)
        }
    }
}
