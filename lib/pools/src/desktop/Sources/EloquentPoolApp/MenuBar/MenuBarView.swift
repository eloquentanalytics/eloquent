import SwiftUI

struct MenuBarView: View {
    @ObservedObject var coordinator: AppCoordinator
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch coordinator.bootState {
            case .booting:
                Text("Booting…")
            case .setupRequired:
                Text("Setup required")
                Button("Open setup") { openWindow(id: "main") }
            case .ready:
                readyContent
            case .failed(let message):
                Text("Failed: \(message)")
                    .foregroundStyle(.red)
            }
        }
        .padding(12)
        .frame(width: 240)
    }

    @ViewBuilder
    private var readyContent: some View {
        Text("Balance: \(coordinator.balanceDisplay)")
            .font(.headline)
        Text("In flight: \(coordinator.inflightCount)")
            .font(.subheadline)
            .foregroundStyle(.secondary)
        Divider()
        Button(coordinator.isPolling ? "Pause polling" : "Resume polling") {
            coordinator.isPolling.toggle()
        }
        Button("Open dashboard") {
            openWindow(id: "main")
        }
        Divider()
        Button("Quit") {
            NSApp.terminate(nil)
        }
    }
}
