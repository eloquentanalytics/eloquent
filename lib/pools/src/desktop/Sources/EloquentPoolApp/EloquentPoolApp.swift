import SwiftUI
import EloquentPool

@main
struct EloquentPoolApp: App {
    @StateObject private var coordinator = AppCoordinator()

    var body: some Scene {
        MenuBarExtra("Eloquent Pool", systemImage: "circle.dotted") {
            MenuBarView(coordinator: coordinator)
        }
        .menuBarExtraStyle(.window)

        Window("Eloquent Pool", id: "main") {
            MainWindowView(coordinator: coordinator)
        }
        .windowResizability(.contentMinSize)
    }
}

/// Top-level coordinator that owns the long-lived services: keychain,
/// attestation, pool client, polling daemon. Views observe published
/// state for display; they never instantiate services themselves.
///
/// Wiring is done in `boot()`; the app stays in a "loading" state
/// until boot completes (or a setup-required state if boot detects
/// no signed-in identity).
@MainActor
final class AppCoordinator: ObservableObject {
    @Published var isPolling = false
    @Published var balanceDisplay = "—"
    @Published var inflightCount = 0
    @Published var bootState: BootState = .booting

    private var keychain: KeychainVault?
    private var attestProvider: AppAttestProvider?

    enum BootState {
        case booting
        case setupRequired
        case ready
        case failed(String)
    }

    init() {
        Task { await boot() }
    }

    func boot() async {
        let vault = KeychainVault()
        self.keychain = vault
        self.attestProvider = AppAttestProvider(keychain: vault)

        // First-run check: do we have a session?
        do {
            _ = try vault.read(account: "oauth.session")
            bootState = .ready
        } catch {
            bootState = .setupRequired
        }
    }
}
