import Foundation

/// NSXPCConnection protocol exposed by the runtime XPC service to
/// the app shell. Declared `@objc` because NSXPCConnection requires
/// an Objective-C runtime-visible interface.
///
/// The protocol is intentionally narrow:
///   - load a model the app shell has already verified
///   - run a single inference
///   - report status (loaded model, supervisor health)
///
/// The runtime service can do nothing else of consequence. No
/// network. No arbitrary subprocess. No filesystem outside its
/// container. Calls outside this protocol are rejected by
/// `NSXPCInterface` (via NSSecureCoding allowlists).
@objc public protocol RuntimeServiceProtocol {
    /// Load a model by id. The weights path is the absolute path of
    /// a file already verified against the catalog manifest (§15) by
    /// the app shell. The XPC service re-verifies the file's SHA-256
    /// against its sibling `.sha256` manifest before handing it to
    /// the inference engine.
    func loadModel(
        modelId: String,
        weightsPath: String,
        withReply reply: @escaping (NSError?) -> Void
    )

    /// Run a single chat completion. `requestJSON` is the OpenAI-
    /// shaped request body. Returns `responseJSON` of the same shape.
    /// The reply carries an error if inference failed; the call
    /// itself never throws across the XPC boundary.
    func runCompletion(
        requestJSON: Data,
        withReply reply: @escaping (Data?, NSError?) -> Void
    )

    /// Diagnostic: is the bundled runtime running, which model is
    /// loaded, what is the SHA-256 of the loaded weights?
    func status(
        withReply reply: @escaping (RuntimeServiceStatus) -> Void
    )

    /// Graceful shutdown — terminates the bundled runtime process
    /// and clears loaded model state. Called by the app shell on
    /// quit.
    func shutdown(
        withReply reply: @escaping () -> Void
    )
}

/// Diagnostic struct returned by `status()`. NSObject + NSSecureCoding
/// for XPC transport.
@objc(EloquentPoolRuntimeServiceStatus)
public final class RuntimeServiceStatus: NSObject, NSSecureCoding {
    public static var supportsSecureCoding: Bool { true }

    @objc public let isRunning: Bool
    @objc public let loadedModelId: String?
    @objc public let loadedWeightsSHA256: String?
    @objc public let runtimeVersion: String?

    public init(
        isRunning: Bool,
        loadedModelId: String?,
        loadedWeightsSHA256: String?,
        runtimeVersion: String?
    ) {
        self.isRunning = isRunning
        self.loadedModelId = loadedModelId
        self.loadedWeightsSHA256 = loadedWeightsSHA256
        self.runtimeVersion = runtimeVersion
    }

    public func encode(with coder: NSCoder) {
        coder.encode(isRunning, forKey: "isRunning")
        coder.encode(loadedModelId, forKey: "loadedModelId")
        coder.encode(loadedWeightsSHA256, forKey: "loadedWeightsSHA256")
        coder.encode(runtimeVersion, forKey: "runtimeVersion")
    }

    public required init?(coder: NSCoder) {
        self.isRunning = coder.decodeBool(forKey: "isRunning")
        self.loadedModelId = coder.decodeObject(of: NSString.self, forKey: "loadedModelId") as String?
        self.loadedWeightsSHA256 = coder.decodeObject(of: NSString.self, forKey: "loadedWeightsSHA256") as String?
        self.runtimeVersion = coder.decodeObject(of: NSString.self, forKey: "runtimeVersion") as String?
    }
}

/// Canonical Mach service name for the runtime XPC service. The app
/// shell uses this with `NSXPCConnection(serviceName:)` to connect;
/// the service exports the same name on its NSXPCListener.
public let runtimeServiceName = "com.eloquentanalytics.pool.runtime"
