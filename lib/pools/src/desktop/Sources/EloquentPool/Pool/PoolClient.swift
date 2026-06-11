import Foundation

public enum PoolClientError: Error, Sendable {
    case http(Int, Data)
    case decoding(String)
    case missingAttestation
    case transport(String)
}

public struct PoolClientConfig: Sendable {
    public let baseURL: URL
    public let specialistAPIKey: String

    public init(baseURL: URL, specialistAPIKey: String) {
        self.baseURL = baseURL
        self.specialistAPIKey = specialistAPIKey
    }
}

/// HTTP client for the pool service. Every state-changing call goes
/// through here so the attestation envelope and signature can be
/// attached uniformly.
///
/// The companion `CompleteClient` (for the job board) is similar; the
/// two clients share the attestation-attachment middleware but speak
/// to different services.
public actor PoolClient {
    private let config: PoolClientConfig
    private let attest: AppAttestProvider
    private let session: URLSession

    public init(
        config: PoolClientConfig,
        attest: AppAttestProvider,
        session: URLSession = URLSession(configuration: .ephemeral)
    ) {
        self.config = config
        self.attest = attest
        self.session = session
    }

    /// Posts a per-completion attestation alongside the result. The
    /// envelope is canonicalized and SHA-256'd; App Attest produces a
    /// Secure-Enclave-bound signature over that hash. Both go in
    /// headers so the body remains the OpenAI-shaped chat completion.
    public func postCompletionResult(
        jobId: String,
        responseBody: Data,
        envelope: AssertionEnvelope
    ) async throws {
        let url = config.baseURL
            .appendingPathComponent("v1/jobs")
            .appendingPathComponent(jobId)
            .appendingPathComponent("result")

        let envelopeBytes = try envelope.canonicalBytes()
        let assertion = try await attest.generateAssertion(over: envelope)

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(config.specialistAPIKey)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(envelopeBytes.base64EncodedString(), forHTTPHeaderField: "X-Eq-Attestation-Envelope")
        req.setValue(assertion.base64EncodedString(), forHTTPHeaderField: "X-Eq-Attestation-Signature")
        req.httpBody = responseBody

        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw PoolClientError.transport("\(error)")
        }
        guard let http = response as? HTTPURLResponse else {
            throw PoolClientError.transport("non-HTTP response")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw PoolClientError.http(http.statusCode, data)
        }
    }

    /// Registers the App Attest attestation object against the
    /// enrollment, after first-launch attestation. Spec §14.1.
    public func registerAttestation(
        enrollmentId: String,
        keyId: String,
        attestation: Data
    ) async throws {
        let url = config.baseURL
            .appendingPathComponent("api/desktop/attestation/register")

        let body: [String: String] = [
            "enrollment_id": enrollmentId,
            "key_id": keyId,
            "attestation_b64": attestation.base64EncodedString()
        ]
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(config.specialistAPIKey)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw PoolClientError.transport("\(error)")
        }
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? -1
            throw PoolClientError.http(code, data)
        }
    }

    /// Fetches a fresh attestation challenge from the pool. The
    /// returned bytes are SHA-256'd as `clientDataHash` for
    /// `DCAppAttestService.attestKey`. Spec §14.1.
    public func fetchAttestationChallenge() async throws -> Data {
        let url = config.baseURL
            .appendingPathComponent("api/desktop/attestation/challenge")

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(config.specialistAPIKey)", forHTTPHeaderField: "Authorization")

        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw PoolClientError.transport("\(error)")
        }
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? -1
            throw PoolClientError.http(code, data)
        }

        struct ChallengeResponse: Decodable {
            let challengeB64: String

            enum CodingKeys: String, CodingKey {
                case challengeB64 = "challenge_b64"
            }
        }
        do {
            let decoded = try JSONDecoder().decode(ChallengeResponse.self, from: data)
            guard let bytes = Data(base64Encoded: decoded.challengeB64) else {
                throw PoolClientError.decoding("invalid base64 challenge")
            }
            return bytes
        } catch let error as PoolClientError {
            throw error
        } catch {
            throw PoolClientError.decoding("\(error)")
        }
    }
}
