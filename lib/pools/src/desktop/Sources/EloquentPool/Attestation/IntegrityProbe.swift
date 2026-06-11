import Foundation
import Security
import CryptoKit

public enum IntegrityProbeError: Error, Sendable {
    case appSignatureInvalid(OSStatus)
    case runtimeSignatureInvalid(URL, OSStatus)
    case weightsManifestMissing(URL)
    case weightsHashDrift(URL)
    case canaryCorrupted
}

/// Periodic background probe that re-verifies the app shell's code
/// signature, the inference subprocess binary's code signature,
/// every loaded model's weights hash, and a known-good canary buffer
/// that lives in memory from app startup. Spec `desktop-app.md` §17.
///
/// Probe failures emit a quality event to the pool and, for severe
/// failures (signature breakage, canary corruption), suspend the
/// affected enrollment immediately. The probe runs every 5 minutes
/// and on resume from sleep.
public struct IntegrityProbe: Sendable {
    public let appBundleURL: URL
    public let runtimeBinaryURL: URL
    public let loadedWeights: [URL]
    public let canary: Canary

    public init(
        appBundleURL: URL,
        runtimeBinaryURL: URL,
        loadedWeights: [URL],
        canary: Canary
    ) {
        self.appBundleURL = appBundleURL
        self.runtimeBinaryURL = runtimeBinaryURL
        self.loadedWeights = loadedWeights
        self.canary = canary
    }

    /// Runs a single probe pass. Returns a structured report on
    /// success; throws on any failure (the caller posts the failure
    /// to the pool).
    public func run() throws -> Report {
        try verifySignature(at: appBundleURL, kind: .appShell)
        try verifySignature(at: runtimeBinaryURL, kind: .runtime)

        for url in loadedWeights {
            _ = try WeightsVerifier.verifyLoadTime(fileURL: url)
        }

        try canary.verify()

        return Report(
            timestampMs: Int64(Date().timeIntervalSince1970 * 1000),
            checkedAppSignature: true,
            checkedRuntimeSignature: true,
            verifiedWeightsCount: loadedWeights.count,
            canaryOK: true
        )
    }

    public struct Report: Codable, Sendable {
        public let timestampMs: Int64
        public let checkedAppSignature: Bool
        public let checkedRuntimeSignature: Bool
        public let verifiedWeightsCount: Int
        public let canaryOK: Bool
    }

    private enum SignatureKind {
        case appShell, runtime
    }

    private func verifySignature(at url: URL, kind: SignatureKind) throws {
        var staticCode: SecStaticCode?
        let createStatus = SecStaticCodeCreateWithPath(url as CFURL, [], &staticCode)
        guard createStatus == errSecSuccess, let code = staticCode else {
            switch kind {
            case .appShell: throw IntegrityProbeError.appSignatureInvalid(createStatus)
            case .runtime: throw IntegrityProbeError.runtimeSignatureInvalid(url, createStatus)
            }
        }
        let validateStatus = SecStaticCodeCheckValidity(
            code,
            [.enforceRevocationChecks],
            nil
        )
        guard validateStatus == errSecSuccess else {
            switch kind {
            case .appShell: throw IntegrityProbeError.appSignatureInvalid(validateStatus)
            case .runtime: throw IntegrityProbeError.runtimeSignatureInvalid(url, validateStatus)
            }
        }
    }
}

/// A deterministic in-memory canary buffer. Written at app startup
/// with a fixed pattern; hashed at every probe. A drift in the hash
/// indicates crude memory tampering. Sophisticated attackers will
/// skip past the buffer's pages or rewrite it before probing — this
/// is detection of crude attacks, not a defense against all attacks.
public final class Canary: @unchecked Sendable {
    private let expectedHash: String
    private var buffer: [UInt8]

    public init(sizeBytes: Int = 4096, seed: UInt64 = 0x5eed_1ee7_0000_0001) {
        var rng = SeededRNG(state: seed)
        var bytes = [UInt8](repeating: 0, count: sizeBytes)
        for i in 0..<sizeBytes {
            bytes[i] = UInt8(truncatingIfNeeded: rng.next())
        }
        self.buffer = bytes
        self.expectedHash = SHA256.hash(data: Data(bytes))
            .map { String(format: "%02x", $0) }.joined()
    }

    public func verify() throws {
        let actual = SHA256.hash(data: Data(buffer))
            .map { String(format: "%02x", $0) }.joined()
        guard actual == expectedHash else {
            throw IntegrityProbeError.canaryCorrupted
        }
    }
}

private struct SeededRNG {
    var state: UInt64
    mutating func next() -> UInt64 {
        // splitmix64 — small, fast, deterministic.
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}
