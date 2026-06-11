import Foundation
import CryptoKit

public enum WeightsError: Error, Sendable {
    case fileNotFound(URL)
    case hashMismatch(expected: String, actual: String, at: URL)
    case readFailed(String)
    case manifestNotFound(URL)
    case manifestMalformed(String)
}

/// Hashes and verifies downloaded model weights against the catalog's
/// published SHA-256. Three calls into this matter:
///
///   - `sha256(of:)` during download to compute the streaming hash.
///   - `verify(fileURL:expectedSHA256:)` at the end of download.
///   - `verifyLoadTime(fileURL:)` immediately before handing the file
///     to the inference subprocess on every load.
///
/// See spec `desktop-app.md` §15.
public enum WeightsVerifier {
    /// Streaming SHA-256 of a file. Chunked to avoid loading
    /// multi-gigabyte weights into memory all at once.
    public static func sha256(
        of fileURL: URL,
        chunkSize: Int = 1 << 20
    ) throws -> String {
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            throw WeightsError.fileNotFound(fileURL)
        }

        let handle: FileHandle
        do {
            handle = try FileHandle(forReadingFrom: fileURL)
        } catch {
            throw WeightsError.readFailed("open: \(error)")
        }
        defer { try? handle.close() }

        var hasher = SHA256()
        while true {
            do {
                guard let chunk = try handle.read(upToCount: chunkSize),
                      !chunk.isEmpty else {
                    break
                }
                hasher.update(data: chunk)
            } catch {
                throw WeightsError.readFailed("read: \(error)")
            }
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// Verifies the file's SHA-256 matches the expected hex string.
    /// Throws `WeightsError.hashMismatch` on mismatch.
    public static func verify(
        fileURL: URL,
        expectedSHA256: String
    ) throws {
        let actual = try sha256(of: fileURL)
        let expected = expectedSHA256.lowercased()
        guard actual == expected else {
            throw WeightsError.hashMismatch(
                expected: expected,
                actual: actual,
                at: fileURL
            )
        }
    }

    /// Writes the sibling `.sha256` manifest that subsequent
    /// `verifyLoadTime` calls read.
    public static func writeManifest(
        fileURL: URL,
        sha256: String,
        modelId: String,
        verifiedAt: Date = Date()
    ) throws {
        let manifest = WeightsManifest(
            modelId: modelId,
            sha256: sha256.lowercased(),
            verifiedAt: verifiedAt
        )
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted]
        let data = try encoder.encode(manifest)
        try data.write(to: manifestURL(for: fileURL), options: .atomic)
    }

    /// Reads the sibling manifest and re-hashes the file. The two
    /// must agree, else the file is treated as tampered. Called on
    /// every load from `OllamaSupervisor.loadModel`.
    public static func verifyLoadTime(fileURL: URL) throws -> WeightsManifest {
        let manifestPath = manifestURL(for: fileURL)
        guard FileManager.default.fileExists(atPath: manifestPath.path) else {
            throw WeightsError.manifestNotFound(manifestPath)
        }
        let raw: Data
        do {
            raw = try Data(contentsOf: manifestPath)
        } catch {
            throw WeightsError.readFailed("manifest: \(error)")
        }

        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let manifest: WeightsManifest
        do {
            manifest = try decoder.decode(WeightsManifest.self, from: raw)
        } catch {
            throw WeightsError.manifestMalformed("\(error)")
        }

        try verify(fileURL: fileURL, expectedSHA256: manifest.sha256)
        return manifest
    }

    private static func manifestURL(for fileURL: URL) -> URL {
        fileURL.deletingPathExtension()
            .appendingPathExtension("\(fileURL.pathExtension).sha256")
    }
}

public struct WeightsManifest: Codable, Sendable, Equatable {
    public let modelId: String
    public let sha256: String
    public let verifiedAt: Date

    public init(modelId: String, sha256: String, verifiedAt: Date) {
        self.modelId = modelId
        self.sha256 = sha256
        self.verifiedAt = verifiedAt
    }
}
