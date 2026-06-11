import XCTest
@testable import EloquentPool

final class AssertionEnvelopeTests: XCTestCase {
    /// Canonical bytes must be deterministic across runs and across
    /// platforms. The pool's server-side verification recomputes the
    /// hash from the same JSON; if encoding diverges between client
    /// and server, every completion fails verification.
    func testCanonicalEncodingIsDeterministic() throws {
        let envelope = makeFixture()
        let first = try envelope.canonicalBytes()
        let second = try envelope.canonicalBytes()
        XCTAssertEqual(first, second)
    }

    func testCanonicalEncodingHasSortedKeys() throws {
        let envelope = makeFixture()
        let bytes = try envelope.canonicalBytes()
        let json = String(data: bytes, encoding: .utf8) ?? ""
        let appVersionIdx = json.range(of: "\"appVersion\"")!.lowerBound
        let jobIdIdx = json.range(of: "\"jobId\"")!.lowerBound
        XCTAssertLessThan(appVersionIdx, jobIdIdx)
    }

    func testCanonicalHashStableAcrossEqualEnvelopes() throws {
        let a = makeFixture()
        let b = makeFixture()
        XCTAssertEqual(try a.canonicalHash(), try b.canonicalHash())
    }

    func testDifferentNoncesProduceDifferentHashes() throws {
        var a = makeFixture()
        var b = makeFixture()
        // Re-create with different challenge nonce.
        a = AssertionEnvelope(
            appVersion: a.appVersion,
            appBinaryHash: a.appBinaryHash,
            runtimeKind: a.runtimeKind,
            runtimeVersion: a.runtimeVersion,
            runtimeBinaryHash: a.runtimeBinaryHash,
            weightsHash: a.weightsHash,
            modelId: a.modelId,
            specialistHandle: a.specialistHandle,
            jobId: a.jobId,
            promptHash: a.promptHash,
            outputHash: a.outputHash,
            challengeNonce: "nonce-A",
            timestampMs: a.timestampMs,
            hardware: a.hardware
        )
        b = AssertionEnvelope(
            appVersion: b.appVersion,
            appBinaryHash: b.appBinaryHash,
            runtimeKind: b.runtimeKind,
            runtimeVersion: b.runtimeVersion,
            runtimeBinaryHash: b.runtimeBinaryHash,
            weightsHash: b.weightsHash,
            modelId: b.modelId,
            specialistHandle: b.specialistHandle,
            jobId: b.jobId,
            promptHash: b.promptHash,
            outputHash: b.outputHash,
            challengeNonce: "nonce-B",
            timestampMs: b.timestampMs,
            hardware: b.hardware
        )
        XCTAssertNotEqual(try a.canonicalHash(), try b.canonicalHash())
    }

    func testCanonicalJSONHashIsStableAcrossKeyOrder() throws {
        // Two JSON bodies with the same keys in different orders must
        // hash to the same value.
        let a = #"{"b":2,"a":1}"#.data(using: .utf8)!
        let b = #"{"a":1,"b":2}"#.data(using: .utf8)!
        let ha = try CanonicalHasher.canonicalJSONSHA256Hex(a)
        let hb = try CanonicalHasher.canonicalJSONSHA256Hex(b)
        XCTAssertEqual(ha, hb)
    }

    // MARK: - fixture

    private func makeFixture() -> AssertionEnvelope {
        AssertionEnvelope(
            appVersion: "1.0.0",
            appBinaryHash: "aaaa",
            runtimeKind: .ollama,
            runtimeVersion: "0.4.7",
            runtimeBinaryHash: "bbbb",
            weightsHash: "cccc",
            modelId: "llama-3.3-70b-instruct-q4",
            specialistHandle: "phil-actionitems",
            jobId: "job-1",
            promptHash: "dddd",
            outputHash: "eeee",
            challengeNonce: "nonce-1",
            timestampMs: 1_717_977_600_000,
            hardware: HardwareProfile(
                chip: "Apple M3 Max",
                chipFamily: "M3",
                totalRAMBytes: 68_719_476_736,
                osVersion: "macOS 26.0",
                modelIdentifier: "Mac15,9",
                sipEnabled: true,
                bootArgsEmpty: true
            )
        )
    }
}
