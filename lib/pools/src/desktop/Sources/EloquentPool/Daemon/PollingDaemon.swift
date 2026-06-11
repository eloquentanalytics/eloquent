import Foundation
import CryptoKit

public enum PollingError: Error, Sendable {
    case stopped
    case missingAttestation
    case completionFailed(String)
    case relayFailed(String)
}

/// One polling loop per enrollment. Each instance:
///
///   1. Long-polls `complete` for work bound to this enrollment's
///      specialist (`POST /v1/jobs/next`).
///   2. Dispatches the work either to the local runtime XPC service
///      (self-hosted) or to the hosted-relay provider.
///   3. Builds an `AssertionEnvelope`, generates an App Attest
///      assertion over it, and posts the result back with the
///      attestation headers.
///
/// The daemon is reentrant per enrollment — multiple enrollments
/// run concurrently as independent Task hierarchies. A single
/// enrollment processes one job at a time (the per-specialist
/// constraint from `complete` spec §1.3).
public actor PollingDaemon {
    public struct Config: Sendable {
        public let completeBaseURL: URL
        public let pollWaitSeconds: Int
        public let heartbeatIntervalSeconds: Int
        public let backoffMaxSeconds: Int
        public let appVersion: String
        public let appBinaryHash: String

        public init(
            completeBaseURL: URL,
            pollWaitSeconds: Int = 30,
            heartbeatIntervalSeconds: Int = 15,
            backoffMaxSeconds: Int = 60,
            appVersion: String,
            appBinaryHash: String
        ) {
            self.completeBaseURL = completeBaseURL
            self.pollWaitSeconds = pollWaitSeconds
            self.heartbeatIntervalSeconds = heartbeatIntervalSeconds
            self.backoffMaxSeconds = backoffMaxSeconds
            self.appVersion = appVersion
            self.appBinaryHash = appBinaryHash
        }
    }

    private let config: Config
    private let attest: AppAttestProvider
    private let runtime: RuntimeClient
    private let session: URLSession
    private var loops: [UUID: Task<Void, Never>] = [:]
    private var stopped = false

    public init(
        config: Config,
        attest: AppAttestProvider,
        runtime: RuntimeClient,
        session: URLSession = URLSession(configuration: .ephemeral)
    ) {
        self.config = config
        self.attest = attest
        self.runtime = runtime
        self.session = session
    }

    /// Start a per-enrollment polling loop. Idempotent: starting an
    /// enrollment that is already running is a no-op.
    public func start(enrollment: Enrollment) {
        guard !stopped else { return }
        guard loops[enrollment.id] == nil else { return }
        let task = Task<Void, Never> { [weak self] in
            guard let self else { return }
            await self.runLoop(for: enrollment)
        }
        loops[enrollment.id] = task
    }

    /// Stop a single enrollment's loop. Releases any in-flight job
    /// gracefully on next iteration boundary.
    public func stop(enrollment: Enrollment) {
        loops[enrollment.id]?.cancel()
        loops.removeValue(forKey: enrollment.id)
    }

    /// Stop every loop and prevent new starts. Called on Quit.
    public func stopAll() {
        stopped = true
        for (_, task) in loops { task.cancel() }
        loops.removeAll()
    }

    // MARK: - the loop

    private func runLoop(for enrollment: Enrollment) async {
        var backoffSeconds = 1
        while !Task.isCancelled {
            do {
                guard let job = try await fetchNext(enrollment: enrollment) else {
                    try await Task.sleep(for: .seconds(1))
                    backoffSeconds = 1
                    continue
                }

                let heartbeatTask = Task { [weak self, enrollment] in
                    await self?.heartbeatLoop(jobId: job.id, enrollment: enrollment)
                }
                defer { heartbeatTask.cancel() }

                do {
                    let (responseJSON, weightsHash) = try await dispatch(job: job, enrollment: enrollment)
                    let envelope = try buildEnvelope(
                        job: job,
                        enrollment: enrollment,
                        weightsHash: weightsHash,
                        responseJSON: responseJSON
                    )
                    try await deliver(
                        jobId: job.id,
                        enrollment: enrollment,
                        responseJSON: responseJSON,
                        envelope: envelope
                    )
                    backoffSeconds = 1
                } catch {
                    try? await release(jobId: job.id, enrollment: enrollment, reason: "\(error)")
                    backoffSeconds = min(backoffSeconds * 2, config.backoffMaxSeconds)
                    try? await Task.sleep(for: .seconds(backoffSeconds))
                }
            } catch is CancellationError {
                return
            } catch {
                backoffSeconds = min(backoffSeconds * 2, config.backoffMaxSeconds)
                try? await Task.sleep(for: .seconds(backoffSeconds))
            }
        }
    }

    private func heartbeatLoop(jobId: String, enrollment: Enrollment) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(config.heartbeatIntervalSeconds))
            if Task.isCancelled { return }
            _ = try? await heartbeat(jobId: jobId, enrollment: enrollment)
        }
    }

    // MARK: - dispatch

    private func dispatch(
        job: Job,
        enrollment: Enrollment
    ) async throws -> (responseJSON: Data, weightsHash: String) {
        switch enrollment.mode {
        case .selfHosted:
            guard let weightsPath = enrollment.weightsPath else {
                throw PollingError.completionFailed("no weightsPath")
            }
            // Re-verify weights before crossing the trust boundary
            // into the XPC service. The XPC service re-verifies on
            // its side too — defense in depth.
            let manifest = try WeightsVerifier.verifyLoadTime(fileURL: weightsPath)
            try await runtime.loadModel(
                modelId: enrollment.modelId ?? "unknown",
                weightsPath: weightsPath.path
            )
            let responseJSON = try await runtime.runCompletion(requestJSON: job.requestJSON)
            return (responseJSON, manifest.sha256)

        case .hostedRelay:
            // Hosted-relay path stub — wired up against the
            // provider's OpenAI-compatible endpoint in a follow-up.
            // For now we error so the daemon's failure path is
            // exercised in tests.
            throw PollingError.relayFailed("hosted_relay path not implemented in scaffold")
        }
    }

    // MARK: - envelope

    private func buildEnvelope(
        job: Job,
        enrollment: Enrollment,
        weightsHash: String,
        responseJSON: Data
    ) throws -> AssertionEnvelope {
        let promptHash = try CanonicalHasher.canonicalJSONSHA256Hex(job.requestJSON)
        let outputHash = try CanonicalHasher.canonicalJSONSHA256Hex(responseJSON)
        return AssertionEnvelope(
            appVersion: config.appVersion,
            appBinaryHash: config.appBinaryHash,
            runtimeKind: enrollment.mode == .selfHosted ? .ollama : .hostedRelay,
            runtimeVersion: "0.0.1-scaffold",
            runtimeBinaryHash: "TODO",
            weightsHash: weightsHash,
            modelId: enrollment.modelId ?? "unknown",
            specialistHandle: enrollment.handle,
            jobId: job.id,
            promptHash: promptHash,
            outputHash: outputHash,
            challengeNonce: job.attestationNonce,
            timestampMs: Int64(Date().timeIntervalSince1970 * 1000),
            hardware: HardwareProfile.current()
        )
    }

    // MARK: - HTTP to complete

    private struct Job: Sendable {
        let id: String
        let attestationNonce: String
        let requestJSON: Data
    }

    private func fetchNext(enrollment: Enrollment) async throws -> Job? {
        let url = config.completeBaseURL.appendingPathComponent("v1/jobs/next")
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(enrollment.specialistAPIKey)", forHTTPHeaderField: "Authorization")
        req.setValue("\(config.pollWaitSeconds)", forHTTPHeaderField: "X-Eq-Long-Poll-Seconds")
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw PollingError.completionFailed("non-HTTP response")
        }
        if http.statusCode == 204 { return nil }
        guard (200..<300).contains(http.statusCode) else {
            throw PollingError.completionFailed("HTTP \(http.statusCode)")
        }
        struct Envelope: Decodable {
            let id: String
            let attestationNonce: String
            let request: Data?
            enum CodingKeys: String, CodingKey {
                case id
                case attestationNonce = "attestation_nonce"
                case request
            }
        }
        // The `complete` spec returns the request as JSON, not bytes;
        // for the scaffold we accept the raw body as the request payload.
        struct PendingEnvelope: Decodable {
            let id: String
            let attestationNonce: String
            let request: JSONValue?
            enum CodingKeys: String, CodingKey {
                case id
                case attestationNonce = "attestation_nonce"
                case request
            }
        }
        let decoded = try JSONDecoder().decode(PendingEnvelope.self, from: data)
        let requestJSON: Data
        if let request = decoded.request {
            requestJSON = try JSONEncoder().encode(request)
        } else {
            requestJSON = Data()
        }
        return Job(
            id: decoded.id,
            attestationNonce: decoded.attestationNonce,
            requestJSON: requestJSON
        )
    }

    private func heartbeat(jobId: String, enrollment: Enrollment) async throws {
        let url = config.completeBaseURL.appendingPathComponent("v1/jobs/\(jobId)/heartbeat")
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(enrollment.specialistAPIKey)", forHTTPHeaderField: "Authorization")
        _ = try await session.data(for: req)
    }

    private func deliver(
        jobId: String,
        enrollment: Enrollment,
        responseJSON: Data,
        envelope: AssertionEnvelope
    ) async throws {
        let url = config.completeBaseURL.appendingPathComponent("v1/jobs/\(jobId)/result")

        let envelopeBytes = try envelope.canonicalBytes()
        let assertion = try await attest.generateAssertion(over: envelope)

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(enrollment.specialistAPIKey)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(envelopeBytes.base64EncodedString(), forHTTPHeaderField: "X-Eq-Attestation-Envelope")
        req.setValue(assertion.base64EncodedString(), forHTTPHeaderField: "X-Eq-Attestation-Signature")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "response": try JSONSerialization.jsonObject(with: responseJSON)
        ])
        let (_, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? -1
            throw PollingError.completionFailed("deliver HTTP \(code)")
        }
    }

    private func release(jobId: String, enrollment: Enrollment, reason: String) async throws {
        let url = config.completeBaseURL.appendingPathComponent("v1/jobs/\(jobId)/release")
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(enrollment.specialistAPIKey)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["reason": reason])
        _ = try await session.data(for: req)
    }
}

/// Minimal JSON-passthrough value so we can decode an arbitrary
/// `request` object from the `complete` job envelope and re-encode
/// it as canonical JSON for the runtime call.
enum JSONValue: Codable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null; return }
        if let b = try? c.decode(Bool.self) { self = .bool(b); return }
        if let n = try? c.decode(Double.self) { self = .number(n); return }
        if let s = try? c.decode(String.self) { self = .string(s); return }
        if let a = try? c.decode([JSONValue].self) { self = .array(a); return }
        if let o = try? c.decode([String: JSONValue].self) { self = .object(o); return }
        throw DecodingError.dataCorruptedError(
            in: c,
            debugDescription: "unsupported JSON value"
        )
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }
}
