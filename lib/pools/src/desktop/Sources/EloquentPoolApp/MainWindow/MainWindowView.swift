import SwiftUI
import EloquentPool

struct MainWindowView: View {
    @ObservedObject var coordinator: AppCoordinator
    @State private var selection: Section? = .home

    enum Section: String, Identifiable, CaseIterable {
        case home, enrollments, models, relays, earnings, cashout, logs

        var id: String { rawValue }

        var label: String {
            switch self {
            case .home: return "Home"
            case .enrollments: return "Enrollments"
            case .models: return "Models"
            case .relays: return "Hosted Relays"
            case .earnings: return "Earnings"
            case .cashout: return "Cash-out"
            case .logs: return "Logs"
            }
        }

        var systemImage: String {
            switch self {
            case .home: return "house"
            case .enrollments: return "person.2"
            case .models: return "shippingbox"
            case .relays: return "network"
            case .earnings: return "dollarsign.circle"
            case .cashout: return "banknote"
            case .logs: return "doc.text"
            }
        }
    }

    var body: some View {
        NavigationSplitView {
            List(Section.allCases, selection: $selection) { section in
                Label(section.label, systemImage: section.systemImage)
                    .tag(section)
            }
            .navigationTitle("Eloquent Pool")
        } detail: {
            content(for: selection ?? .home)
        }
        .frame(minWidth: 800, minHeight: 600)
    }

    @ViewBuilder
    private func content(for section: Section) -> some View {
        switch section {
        case .home: HomeView(coordinator: coordinator)
        case .enrollments: PlaceholderView(title: "Enrollments")
        case .models: PlaceholderView(title: "Models")
        case .relays: PlaceholderView(title: "Hosted Relays")
        case .earnings: PlaceholderView(title: "Earnings")
        case .cashout: PlaceholderView(title: "Cash-out")
        case .logs: PlaceholderView(title: "Logs")
        }
    }
}

private struct HomeView: View {
    @ObservedObject var coordinator: AppCoordinator

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Welcome back")
                .font(.largeTitle)
            BalanceCard(displayValue: coordinator.balanceDisplay)
            Text("Active enrollments")
                .font(.headline)
            Text("Placeholder: list of enrollments.")
                .foregroundStyle(.secondary)
            Spacer()
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct BalanceCard: View {
    let displayValue: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Available")
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(displayValue)
                .font(.system(size: 32, weight: .semibold, design: .rounded))
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.regularMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

private struct PlaceholderView: View {
    let title: String
    var body: some View {
        VStack {
            Text(title).font(.title)
            Text("Not implemented in the scaffold.")
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
