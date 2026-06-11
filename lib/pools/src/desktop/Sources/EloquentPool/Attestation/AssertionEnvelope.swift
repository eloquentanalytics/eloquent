import Foundation
import CryptoKit

/// The canonical structured data that an App Attest assertion signs
/// on every completion. The pool reconstructs this on the server side
/// and verifies the signature against the device's stored public key.
///
/// Canonicalization: JSON with sorted keys, no whitespace, UTF-8. Both
/// sides hash the same bytes so verification is reproducible. See
/// spec `desktop-app.md` §14.2.
public struct AssertionEnvelope: Codable, Sendable, Equatable {
    public let appVersion: String
    public let appBinaryHash: String
    public let runtimeKind: RuntimeKind
    public let runtimeVersion: String
    public let runtimeBinaryHash: String
    public let weightsHash: String
    public let modelId: String
    public let specialistHandle: String
    public let jobId: String
    public let promptHash: String
    public let outputHash: String
    public let challengeNonce: String
    public let timestampMs: Int64
    public let hardware: HardwareProfile

    public enum RuntimeKind: String, Codable, Sendable {
        case ollama
        case mlx
        case hostedRelay = "hosted_relay"
    }

    public init(
        appVersion: String,
        appBinaryHash: String,
        runtimeKind: RuntimeKind,
        runtimeVersion: String,
        runtimeBinaryHash: String,
        weightsHash: String,
        modelId: String,
        specialistHandle: String,
        jobId: String,
        promptHash: String,
        outputHash: String,
        challengeNonce: String,
        timestampMs: Int64,
        hardware: HardwareProfile
    ) {
        self.appVersion = appVersion
        self.appBinaryHash = appBinaryHash
        self.runtimeKind = runtimeKind
        self.runtimeVersion = runtimeVersion
        self.runtimeBinaryHash = runtimeBinaryHash
        self.weightsHash = weightsHash
        self.modelId = modelId
        self.specialistHandle = specialistHandle
        self.jobId = jobId
        self.promptHash = promptHash
        self.outputHash = outputHash
        self.challengeNonce = challengeNonce
        self.timestampMs = timestampMs
        self.hardware = hardware
    }

    /// Canonical encoding for hashing. Sorted keys + no whitespace +
    /// no escaped slashes so both ends produce identical bytes.
    public func canonicalBytes() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        encoder.dateEncodingStrategy = .iso8601
        return try encoder.encode(self)
    }

    /// SHA-256 of the canonical bytes. This is the value handed to
    /// `DCAppAttestService.generateAssertion` as `clientDataHash`.
    public func canonicalHash() throws -> Data {
        let bytes = try canonicalBytes()
        return Data(SHA256.hash(data: bytes))
    }
}

/// Helper to canonical-hash an arbitrary request/response JSON body
/// so the envelope's `promptHash` / `outputHash` fields are computed
/// the same way on both ends.
public enum CanonicalHasher {
    public static func sha256Hex(of bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    /// Re-encode a JSON body in canonical form (sorted keys, no
    /// whitespace) then SHA-256 it. Use this anywhere the envelope
    /// holds a hash of structured JSON so verification is stable
    /// across whitespace and key-order differences.
    public static func canonicalJSONSHA256Hex(_ bytes: Data) throws -> String {
        let obj = try JSONSerialization.jsonObject(with: bytes, options: [.fragmentsAllowed])
        let canonical = try JSONSerialization.data(
            withJSONObject: obj,
            options: [.sortedKeys, .withoutEscapingSlashes]
        )
        return sha256Hex(of: canonical)
    }
}
