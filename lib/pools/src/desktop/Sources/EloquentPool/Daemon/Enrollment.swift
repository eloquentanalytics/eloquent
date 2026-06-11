import Foundation

/// In-memory representation of a registered enrollment from the
/// pool. One enrollment maps to one specialist on the pool side and
/// drives one polling loop on the daemon side.
public struct Enrollment: Sendable, Identifiable, Hashable, Codable {
    public let id: UUID
    public let handle: String
    public let specialistAPIKey: String
    public let mode: Mode
    public let modelId: String?               // self-hosted only
    public let weightsPath: URL?              // self-hosted only
    public let relayProvider: RelayProvider?  // hosted-relay only

    public enum Mode: String, Codable, Sendable {
        case selfHosted = "self_hosted"
        case hostedRelay = "hosted_relay"
    }

    public enum RelayProvider: String, Codable, Sendable {
        case openrouter
        case together
        case fireworks
        case groq
        case cerebras
        case deepinfra
    }

    public init(
        id: UUID = UUID(),
        handle: String,
        specialistAPIKey: String,
        mode: Mode,
        modelId: String? = nil,
        weightsPath: URL? = nil,
        relayProvider: RelayProvider? = nil
    ) {
        self.id = id
        self.handle = handle
        self.specialistAPIKey = specialistAPIKey
        self.mode = mode
        self.modelId = modelId
        self.weightsPath = weightsPath
        self.relayProvider = relayProvider
    }
}
