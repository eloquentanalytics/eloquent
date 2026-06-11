import Foundation
import Security

public enum SupervisorError: Error, Sendable {
    case binaryNotFound(URL)
    case codeSignatureInvalid(URL, OSStatus)
    case launchFailed(String)
    case socketTimeout
    case unexpectedExit(Int32)
    case alreadyRunning
    case notRunning
}

/// Supervises the bundled Ollama (or MLX-runner) child process.
///
/// **This actor lives INSIDE the XPC runtime service**, not in the
/// app shell. That is what gives the no-network guarantee: the XPC
/// service was spawned by launchd with the runtime entitlements
/// (which omit `network.client`), and any subprocess this actor
/// spawns inherits the service's sandbox. So the bundled Ollama
/// binary, even though it can normally reach the internet, gets a
/// `socket() -> EPERM` from the kernel here.
///
/// Spawning the bundled binary as a Process from the *app shell*
/// would NOT achieve this — see spec §13.6 for the
/// inheritance-direction subtlety.
///
/// The properties this actor must preserve:
///
///   1. The bundled inference binary's code signature MUST be verified
///      against our Developer ID before launch. A binary modified
///      after install fails this check.
///   2. The subprocess MUST bind only to a Unix domain socket inside
///      the XPC service's container. Never a TCP port. (And it
///      could not reach a TCP port anyway because of the inherited
///      sandbox, but defense in depth.)
///   3. The subprocess MUST be terminated cleanly on shutdown so a
///      stale instance does not outlive the XPC service.
///
/// See spec `desktop-app.md` §13.6 and §13.7. Changes here are
/// security-significant; the test suite has assertions on the
/// launch environment.
public actor OllamaSupervisor {
    public struct Config: Sendable {
        public let binaryURL: URL
        public let weightsDirectory: URL
        public let socketURL: URL
        public let requiredCertificateCommonName: String

        public init(
            binaryURL: URL,
            weightsDirectory: URL,
            socketURL: URL,
            requiredCertificateCommonName: String = "Developer ID Application: Eloquent Analytics"
        ) {
            self.binaryURL = binaryURL
            self.weightsDirectory = weightsDirectory
            self.socketURL = socketURL
            self.requiredCertificateCommonName = requiredCertificateCommonName
        }
    }

    private let config: Config
    private var process: Process?

    public init(config: Config) {
        self.config = config
    }

    public func start() async throws {
        guard process == nil else { throw SupervisorError.alreadyRunning }
        guard FileManager.default.fileExists(atPath: config.binaryURL.path) else {
            throw SupervisorError.binaryNotFound(config.binaryURL)
        }

        // 1. Verify the bundled binary's code signature. A tampered
        //    binary fails this and never executes.
        try verifyCodeSignature(at: config.binaryURL)

        // 2. Tear down any stale socket from a previous run.
        try? FileManager.default.removeItem(at: config.socketURL)

        // 3. Launch under sandbox profile (entitlements pinned at
        //    codesign time — see EloquentPoolRuntime.entitlements).
        let p = Process()
        p.executableURL = config.binaryURL
        p.arguments = ["serve"]

        var environment = ProcessInfo.processInfo.environment
        // OLLAMA_HOST=unix:<path> tells Ollama to bind a Unix domain
        // socket instead of a TCP port. No port is opened on the
        // host, regardless of what the participant configures.
        environment["OLLAMA_HOST"] = "unix://\(config.socketURL.path)"
        environment["OLLAMA_MODELS"] = config.weightsDirectory.path
        // Defense in depth: explicitly clear any proxy environment so
        // even a hypothetical bypass cannot route through HTTP_PROXY.
        environment.removeValue(forKey: "HTTP_PROXY")
        environment.removeValue(forKey: "HTTPS_PROXY")
        environment.removeValue(forKey: "ALL_PROXY")
        environment.removeValue(forKey: "http_proxy")
        environment.removeValue(forKey: "https_proxy")
        environment.removeValue(forKey: "all_proxy")
        p.environment = environment

        do {
            try p.run()
        } catch {
            throw SupervisorError.launchFailed("\(error)")
        }
        process = p

        try await waitForSocket()
    }

    public func stop() async {
        guard let p = process else { return }
        p.terminate()
        // Give it a beat to exit gracefully.
        for _ in 0..<30 {
            if !p.isRunning { break }
            try? await Task.sleep(for: .milliseconds(100))
        }
        if p.isRunning { kill(p.processIdentifier, SIGKILL) }
        process = nil
        try? FileManager.default.removeItem(at: config.socketURL)
    }

    public func isRunning() -> Bool {
        process?.isRunning ?? false
    }

    // MARK: - private

    /// Verifies the bundled binary's code signature against our
    /// Developer ID. Throws if the signature is invalid, expired,
    /// revoked, or signed by a different identity.
    private func verifyCodeSignature(at url: URL) throws {
        var staticCode: SecStaticCode?
        let createStatus = SecStaticCodeCreateWithPath(
            url as CFURL,
            [],
            &staticCode
        )
        guard createStatus == errSecSuccess, let code = staticCode else {
            throw SupervisorError.codeSignatureInvalid(url, createStatus)
        }

        let validateStatus = SecStaticCodeCheckValidity(
            code,
            [.enforceRevocationChecks],
            nil
        )
        guard validateStatus == errSecSuccess else {
            throw SupervisorError.codeSignatureInvalid(url, validateStatus)
        }

        // Pin the signing identity. SecCodeCopySigningInformation
        // returns a dictionary that includes the certificate chain;
        // we check the leaf certificate's common name matches our
        // Developer ID. (A full pin would also lock the
        // certificate's serial number / SHA-1, recorded in the
        // transparency log entry for this release.)
        var infoCF: CFDictionary?
        let infoStatus = SecCodeCopySigningInformation(
            code,
            SecCSFlags(rawValue: kSecCSSigningInformation),
            &infoCF
        )
        guard infoStatus == errSecSuccess,
              let info = infoCF as? [String: Any],
              let chain = info[kSecCodeInfoCertificates as String] as? [SecCertificate],
              let leaf = chain.first else {
            throw SupervisorError.codeSignatureInvalid(url, infoStatus)
        }

        var commonName: CFString?
        let nameStatus = SecCertificateCopyCommonName(leaf, &commonName)
        guard nameStatus == errSecSuccess,
              let cn = commonName as String?,
              cn == config.requiredCertificateCommonName else {
            throw SupervisorError.codeSignatureInvalid(url, nameStatus)
        }
    }

    private func waitForSocket(timeoutSeconds: Int = 15) async throws {
        let deadline = Date().addingTimeInterval(Double(timeoutSeconds))
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: config.socketURL.path) {
                return
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw SupervisorError.socketTimeout
    }
}
