import Foundation
import DeviceCheck
import CryptoKit

/// Errors surfaced by the App Attest flow. The pool's verification
/// path is opinionated about which of these are recoverable vs fatal:
/// see spec `desktop-app.md` §14.6.
public enum AppAttestError: Error, Sendable {
    /// The device or OS does not support App Attest. v1 falls back to
    /// the "soft-verified" tier in this case.
    case unsupported
    /// `generateKey` failed before we received a key id.
    case keyGenerationFailed(String)
    /// First-launch attestation failed against Apple's servers.
    case attestationFailed(String)
    /// A per-completion assertion failed.
    case assertionFailed(String)
    /// We have no persisted key id and `ensureAttestedKey` has not been
    /// called yet.
    case notAttested
}

/// Wraps Apple's `DCAppAttestService` for the first-launch attestation
/// flow (§14.1) and the per-completion assertion flow (§14.3).
///
/// Lifecycle:
///   1. `ensureAttestedKey(challenge:)` once after the first successful
///      enrollment. The challenge comes from
///      `POST /api/desktop/attestation/challenge` on the pool. The
///      returned attestation object is POSTed to
///      `POST /api/desktop/attestation/register` and the pool stores
///      the public key against the enrollment.
///   2. `generateAssertion(envelope:)` for every completion. The
///      result accompanies the completion POST to `complete`.
///
/// The Secure Enclave key id is persisted in Keychain so the same
/// device + same app reuses the same key across launches. Re-installs
/// reuse the existing entry where possible.
public actor AppAttestProvider {
    private let service = DCAppAttestService.shared
    private let keychain: KeychainVault
    private let keyHandleAccount = "appattest.keyId"

    public init(keychain: KeychainVault) {
        self.keychain = keychain
    }

    public var isSupported: Bool { service.isSupported }

    /// Returns the persisted key id, or nil if attestation has not
    /// been completed yet.
    public func persistedKeyId() -> String? {
        try? keychain.read(account: keyHandleAccount)
    }

    /// Performs the first-launch attestation flow. Returns the raw
    /// attestation object to be POSTed to the pool for registration.
    /// Idempotent: if an attestation key is already persisted, returns
    /// nil (caller should not re-register).
    public func ensureAttestedKey(challenge: Data) async throws -> Data? {
        guard service.isSupported else { throw AppAttestError.unsupported }

        if persistedKeyId() != nil {
            return nil
        }

        let keyId = try await generateKey()
        let attestation = try await attestKey(keyId, against: challenge)
        try keychain.write(account: keyHandleAccount, value: keyId)
        return attestation
    }

    /// Generates a per-completion assertion over the envelope. The
    /// envelope is canonicalized, SHA-256'd, and handed to App Attest
    /// as `clientDataHash`.
    public func generateAssertion(over envelope: AssertionEnvelope) async throws -> Data {
        guard service.isSupported else { throw AppAttestError.unsupported }
        guard let keyId = persistedKeyId() else { throw AppAttestError.notAttested }

        let clientDataHash = try envelope.canonicalHash()
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            service.generateAssertion(keyId, clientDataHash: clientDataHash) { assertion, error in
                if let error {
                    continuation.resume(throwing: AppAttestError.assertionFailed("\(error)"))
                    return
                }
                guard let assertion else {
                    continuation.resume(throwing: AppAttestError.assertionFailed("nil assertion"))
                    return
                }
                continuation.resume(returning: assertion)
            }
        }
    }

    // MARK: - private

    private func generateKey() async throws -> String {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<String, Error>) in
            service.generateKey { keyId, error in
                if let error {
                    continuation.resume(throwing: AppAttestError.keyGenerationFailed("\(error)"))
                    return
                }
                guard let keyId else {
                    continuation.resume(throwing: AppAttestError.keyGenerationFailed("nil keyId"))
                    return
                }
                continuation.resume(returning: keyId)
            }
        }
    }

    private func attestKey(_ keyId: String, against challenge: Data) async throws -> Data {
        let clientDataHash = Data(SHA256.hash(data: challenge))
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            service.attestKey(keyId, clientDataHash: clientDataHash) { attestation, error in
                if let error {
                    continuation.resume(throwing: AppAttestError.attestationFailed("\(error)"))
                    return
                }
                guard let attestation else {
                    continuation.resume(throwing: AppAttestError.attestationFailed("nil attestation"))
                    return
                }
                continuation.resume(returning: attestation)
            }
        }
    }
}
