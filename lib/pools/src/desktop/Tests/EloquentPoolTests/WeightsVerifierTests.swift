import XCTest
import CryptoKit
@testable import EloquentPool

final class WeightsVerifierTests: XCTestCase {
    private var tempDir: URL!

    override func setUpWithError() throws {
        tempDir = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("EloquentPoolWeightsTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: tempDir)
    }

    func testSHA256MatchesCryptoKit() throws {
        let url = tempDir.appendingPathComponent("weights.bin")
        let data = Data(repeating: 0x42, count: 1_000_000)
        try data.write(to: url)

        let expected = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let actual = try WeightsVerifier.sha256(of: url)
        XCTAssertEqual(actual, expected)
    }

    func testVerifyMatchPasses() throws {
        let url = tempDir.appendingPathComponent("weights.bin")
        let data = Data(repeating: 0x7, count: 4096)
        try data.write(to: url)
        let expected = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()

        XCTAssertNoThrow(try WeightsVerifier.verify(fileURL: url, expectedSHA256: expected))
    }

    func testVerifyMismatchThrows() throws {
        let url = tempDir.appendingPathComponent("weights.bin")
        try Data(repeating: 0, count: 32).write(to: url)

        XCTAssertThrowsError(try WeightsVerifier.verify(
            fileURL: url,
            expectedSHA256: String(repeating: "f", count: 64)
        )) { error in
            guard case WeightsError.hashMismatch = error else {
                return XCTFail("expected hashMismatch, got \(error)")
            }
        }
    }

    func testVerifyFileNotFoundThrows() throws {
        let url = tempDir.appendingPathComponent("missing.bin")
        XCTAssertThrowsError(try WeightsVerifier.verify(
            fileURL: url,
            expectedSHA256: String(repeating: "0", count: 64)
        )) { error in
            guard case WeightsError.fileNotFound = error else {
                return XCTFail("expected fileNotFound, got \(error)")
            }
        }
    }
}
