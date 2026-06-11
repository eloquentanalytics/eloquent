import Foundation
import EloquentPool

/// Accepts incoming NSXPCConnection requests, exports a per-connection
/// RuntimeServiceImpl exporter object.
final class ServiceListenerDelegate: NSObject, NSXPCListenerDelegate {
    private let impl = RuntimeServiceImpl()

    func listener(
        _ listener: NSXPCListener,
        shouldAcceptNewConnection newConnection: NSXPCConnection
    ) -> Bool {
        let interface = NSXPCInterface(with: RuntimeServiceProtocol.self)
        let allowed = NSSet(array: [RuntimeServiceStatus.self]) as! Set<AnyHashable>
        interface.setClasses(
            allowed,
            for: #selector(RuntimeServiceProtocol.status(withReply:)),
            argumentIndex: 0,
            ofReply: true
        )
        newConnection.exportedInterface = interface
        newConnection.exportedObject = impl
        newConnection.resume()
        return true
    }
}

/// Implements `RuntimeServiceProtocol`. The actual inference is
/// delegated to the bundled Ollama / MLX runner via `OllamaSupervisor`
/// — which lives in the EloquentPool library because the supervisor
/// is just process supervision; the security boundary comes from the
/// XPC service's sandbox, not from the supervisor code itself.
final class RuntimeServiceImpl: NSObject, RuntimeServiceProtocol {
    private var supervisor: OllamaSupervisor?
    private var loadedModelId: String?
    private var loadedWeightsSHA256: String?
    private let runtimeVersion = "0.0.1-scaffold"

    func loadModel(
        modelId: String,
        weightsPath: String,
        withReply reply: @escaping (NSError?) -> Void
    ) {
        Task {
            do {
                let weightsURL = URL(fileURLWithPath: weightsPath)
                // Re-verify weights at load time. The app shell verified
                // them at download; we verify again here because the
                // file is now crossing into the trust boundary that
                // signs assertions.
                let manifest = try WeightsVerifier.verifyLoadTime(fileURL: weightsURL)

                let supervisor = OllamaSupervisor(config: makeSupervisorConfig(weightsURL: weightsURL))
                try await supervisor.start()
                self.supervisor = supervisor
                self.loadedModelId = modelId
                self.loadedWeightsSHA256 = manifest.sha256
                reply(nil)
            } catch {
                reply(NSError(
                    domain: "EloquentPoolRuntime.loadModel",
                    code: -1,
                    userInfo: [NSLocalizedDescriptionKey: "\(error)"]
                ))
            }
        }
    }

    func runCompletion(
        requestJSON: Data,
        withReply reply: @escaping (Data?, NSError?) -> Void
    ) {
        Task {
            do {
                let supervisor = try requireSupervisor()
                _ = supervisor // wired up to a real socket-bridged call once Ollama IPC lands
                // Placeholder: write the actual Unix-socket forward
                // to Ollama here. The XPC service has no network so a
                // real HTTP client to localhost cannot route over TCP
                // either — only the AF_UNIX socket Ollama exposes
                // inside the service's container is reachable.
                let placeholder = #"{"id":"scaffold","object":"chat.completion","created":0,"model":"scaffold","choices":[{"index":0,"message":{"role":"assistant","content":"(scaffold response)"},"finish_reason":"stop"}],"usage":{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}}"#.data(using: .utf8)!
                _ = requestJSON
                reply(placeholder, nil)
            } catch {
                reply(nil, NSError(
                    domain: "EloquentPoolRuntime.runCompletion",
                    code: -1,
                    userInfo: [NSLocalizedDescriptionKey: "\(error)"]
                ))
            }
        }
    }

    func status(
        withReply reply: @escaping (RuntimeServiceStatus) -> Void
    ) {
        Task {
            let running = (await supervisor?.isRunning()) ?? false
            reply(RuntimeServiceStatus(
                isRunning: running,
                loadedModelId: loadedModelId,
                loadedWeightsSHA256: loadedWeightsSHA256,
                runtimeVersion: runtimeVersion
            ))
        }
    }

    func shutdown(withReply reply: @escaping () -> Void) {
        Task {
            await supervisor?.stop()
            supervisor = nil
            loadedModelId = nil
            loadedWeightsSHA256 = nil
            reply()
        }
    }

    // MARK: - private

    private func requireSupervisor() throws -> OllamaSupervisor {
        guard let supervisor else {
            throw NSError(
                domain: "EloquentPoolRuntime",
                code: -2,
                userInfo: [NSLocalizedDescriptionKey: "no model loaded"]
            )
        }
        return supervisor
    }

    private func makeSupervisorConfig(weightsURL: URL) -> OllamaSupervisor.Config {
        // Container paths inside the XPC service's sandbox.
        let containerDir = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group.com.eloquentanalytics.pool"
        ) ?? FileManager.default.temporaryDirectory

        return OllamaSupervisor.Config(
            // Bundled binary, signed at release time, lives inside the
            // XPC service bundle.
            binaryURL: Bundle.main.url(forResource: "ollama", withExtension: nil)
                ?? URL(fileURLWithPath: "/dev/null"),
            weightsDirectory: weightsURL.deletingLastPathComponent(),
            socketURL: containerDir.appendingPathComponent("ollama.sock")
        )
    }
}
