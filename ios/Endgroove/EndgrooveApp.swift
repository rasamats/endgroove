import SwiftUI

@main
struct EndgrooveApp: App {
    @StateObject private var navigator = EndgrooveNavigator()

    var body: some Scene {
        WindowGroup {
            ContentView(navigator: navigator)
                .preferredColorScheme(.dark)
                .background(Color(hex: 0x0C0C0F).ignoresSafeArea())
                .onOpenURL { url in
                    navigator.handleIncomingURL(url)
                }
        }
    }
}

final class EndgrooveNavigator: ObservableObject {
    @Published var pendingURL: URL?

    static var baseURLString: String {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "ENDGROOVE_BASE_URL") as? String,
           !configured.isEmpty,
           !configured.hasPrefix("$(") {
            return configured
        }
        return "https://endgroove.netlify.app"
    }

    static var baseURL: URL {
        URL(string: baseURLString) ?? URL(string: "https://endgroove.netlify.app")!
    }

    static func isEndgrooveHost(_ host: String?) -> Bool {
        guard let host = host?.lowercased() else { return false }
        return host == "endgroove.netlify.app"
            || host == "dev--endgroove.netlify.app"
            || host.hasSuffix("--endgroove.netlify.app")
    }

    func handleIncomingURL(_ url: URL) {
        guard let scheme = url.scheme?.lowercased() else { return }
        if (scheme == "https" || scheme == "http"), Self.isEndgrooveHost(url.host) {
            pendingURL = url
            return
        }
        if scheme == "endgroove" {
            var components = URLComponents(url: Self.baseURL, resolvingAgainstBaseURL: false)
            let incoming = URLComponents(url: url, resolvingAgainstBaseURL: false)
            if let path = incoming?.path, !path.isEmpty, path != "/auth", path != "/discogs-oauth" {
                components?.path = path
            }
            let filteredItems = incoming?.queryItems?.filter { $0.name != "ios_oauth" }
            components?.queryItems = (filteredItems?.isEmpty == false) ? filteredItems : nil
            components?.fragment = incoming?.fragment
            if let resolved = components?.url {
                pendingURL = resolved
            }
        }
    }
}

extension Color {
    init(hex: UInt32, opacity: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: opacity)
    }
}
