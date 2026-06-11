import SwiftUI
import EloquentPool

/// First-run setup wizard. Walks the user through the five steps from
/// spec §5: sign in, pick modes, model selection, hosted-relay setup,
/// enrollment + contract.
///
/// Scaffold-level: each step renders a placeholder. Real
/// implementations land alongside the matching API surfaces.
struct SetupWizard: View {
    @ObservedObject var coordinator: AppCoordinator
    @State private var step: Step = .signIn

    enum Step: Int, CaseIterable, Identifiable {
        case signIn, modes, models, relays, enrollment, contract
        var id: Int { rawValue }
        var title: String {
            switch self {
            case .signIn: return "Sign in"
            case .modes: return "Pick modes"
            case .models: return "Select models"
            case .relays: return "Hosted relays"
            case .enrollment: return "Enrollments"
            case .contract: return "Contract"
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            stepHeader
            Divider()
            content
            Spacer()
            navRow
        }
        .padding(24)
        .frame(minWidth: 600, minHeight: 480)
    }

    private var stepHeader: some View {
        HStack(spacing: 12) {
            ForEach(Step.allCases) { s in
                Text(s.title)
                    .font(.caption)
                    .padding(.vertical, 4)
                    .padding(.horizontal, 8)
                    .background(s == step ? Color.accentColor.opacity(0.2) : Color.clear)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch step {
        case .signIn:
            Text("OAuth to pools.eloquentanalytics.com.")
                .foregroundStyle(.secondary)
        case .modes:
            Text("Pick self_hosted, hosted_relay, or both.")
                .foregroundStyle(.secondary)
        case .models:
            Text("Pick from the curated catalog. Hashes verified on download.")
                .foregroundStyle(.secondary)
        case .relays:
            Text("Paste hosted-relay API keys. Closed-frontier vendor keys are rejected.")
                .foregroundStyle(.secondary)
        case .enrollment:
            Text("Pick a handle. The app creates one enrollment per running config.")
                .foregroundStyle(.secondary)
        case .contract:
            Text("Sign the current contractor agreement.")
                .foregroundStyle(.secondary)
        }
    }

    private var navRow: some View {
        HStack {
            Button("Back") { advance(by: -1) }
                .disabled(step == .signIn)
            Spacer()
            Button(step == .contract ? "Finish" : "Continue") {
                if step == .contract {
                    coordinator.bootState = .ready
                } else {
                    advance(by: 1)
                }
            }
            .keyboardShortcut(.defaultAction)
        }
    }

    private func advance(by delta: Int) {
        guard let next = Step(rawValue: step.rawValue + delta) else { return }
        step = next
    }
}
