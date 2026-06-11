import Foundation

public enum RuntimeClientError: Error, Sendable {
    case invalidated
    case interrupted
    case inferenceFailed(String)
    case loadFailed(String)
}

/// App-shell side of the runtime XPC connection. Wraps NSXPCConnection
/// in async/await idioms so callers (the polling daemon) can write
/// straight-line code.
///
/// Lifecycle: one RuntimeClient instance per app launch. The
/// underlying NSXPCConnection is lazily created on first call; the
/// XPC service is spawned by launchd at that moment.
public actor RuntimeClient {
    private let serviceName: String
    private var connection: NSXPCConnection?

    public init(serviceName: String = runtimeServiceName) {
        self.serviceName = serviceName
    }

    /// Tear down the connection — invokes the service's shutdown
    /// handler if it has been set, then invalidates. Idempotent.
    public func invalidate() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            guard let proxy = connection?.remoteObjectProxy as? RuntimeServiceProtocol else {
                connection?.invalidate()
                connection = nil
                continuation.resume()
                return
            }
            proxy.shutdown { [weak self] in
                Task { await self?.invalidateUnderlying() }
                continuation.resume()
            }
        }
    }

    public func loadModel(modelId: String, weightsPath: String) async throws {
        let proxy = try acquireProxy()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            proxy.loadModel(modelId: modelId, weightsPath: weightsPath) { error in
                if let error {
                    continuation.resume(throwing: RuntimeClientError.loadFailed(error.localizedDescription))
                    return
                }
                continuation.resume()
            }
        }
    }

    public func runCompletion(requestJSON: Data) async throws -> Data {
        let proxy = try acquireProxy()
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            proxy.runCompletion(requestJSON: requestJSON) { responseJSON, error in
                if let error {
                    continuation.resume(throwing: RuntimeClientError.inferenceFailed(error.localizedDescription))
                    return
                }
                guard let responseJSON else {
                    continuation.resume(throwing: RuntimeClientError.inferenceFailed("nil response"))
                    return
                }
                continuation.resume(returning: responseJSON)
            }
        }
    }

    public func status() async throws -> RuntimeServiceStatus {
        let proxy = try acquireProxy()
        return await withCheckedContinuation { (continuation: CheckedContinuation<RuntimeServiceStatus, Never>) in
            proxy.status { status in
                continuation.resume(returning: status)
            }
        }
    }

    // MARK: - private

    private func acquireProxy() throws -> RuntimeServiceProtocol {
        if let connection {
            guard let proxy = connection.remoteObjectProxy as? RuntimeServiceProtocol else {
                throw RuntimeClientError.invalidated
            }
            return proxy
        }
        let connection = NSXPCConnection(serviceName: serviceName)
        let interface = NSXPCInterface(with: RuntimeServiceProtocol.self)
        // Allowlist the bespoke NSSecureCoding type that crosses the
        // boundary. Anything not in the allowlist cannot pass.
        let allowed = NSSet(array: [RuntimeServiceStatus.self]) as! Set<AnyHashable>
        interface.setClasses(
            allowed,
            for: #selector(RuntimeServiceProtocol.status(withReply:)),
            argumentIndex: 0,
            ofReply: true
        )
        connection.remoteObjectInterface = interface
        connection.invalidationHandler = { [weak self] in
            Task { await self?.invalidateUnderlying() }
        }
        connection.interruptionHandler = { [weak self] in
            Task { await self?.invalidateUnderlying() }
        }
        connection.resume()
        self.connection = connection
        guard let proxy = connection.remoteObjectProxy as? RuntimeServiceProtocol else {
            throw RuntimeClientError.invalidated
        }
        return proxy
    }

    private func invalidateUnderlying() {
        connection?.invalidate()
        connection = nil
    }
}
