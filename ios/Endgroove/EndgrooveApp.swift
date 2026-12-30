import SwiftUI
import UIKit
import UserNotifications

extension Notification.Name {
    static let endgrooveAPNsTokenUpdated = Notification.Name("EndgrooveAPNsTokenUpdated")
    static let endgrooveAPNsDeepLink = Notification.Name("EndgrooveAPNsDeepLink")
}

final class EndgroovePushManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = EndgroovePushManager()

    private(set) var currentDeviceToken: String?
    private(set) var lastRegistrationError: String?

    var apnsEnvironment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    func configure() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.getNotificationSettings { settings in
            if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
                DispatchQueue.main.async {
                    UIApplication.shared.registerForRemoteNotifications()
                }
            }
        }
    }

    func requestPermission(completion: @escaping (Bool, String) -> Void) {
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            if let error {
                self.lastRegistrationError = error.localizedDescription
            }
            if granted {
                DispatchQueue.main.async {
                    UIApplication.shared.registerForRemoteNotifications()
                }
                completion(true, "authorized")
            } else {
                center.getNotificationSettings { settings in
                    completion(false, Self.statusString(settings.authorizationStatus))
                }
            }
        }
    }

    func getAuthorizationStatus(completion: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            completion(Self.statusString(settings.authorizationStatus))
        }
    }

    func didRegisterForRemoteNotifications(deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        currentDeviceToken = token
        lastRegistrationError = nil
        NotificationCenter.default.post(
            name: .endgrooveAPNsTokenUpdated,
            object: nil,
            userInfo: [
                "token": token,
                "environment": apnsEnvironment
            ]
        )
    }

    func didFailToRegisterForRemoteNotifications(error: Error) {
        lastRegistrationError = error.localizedDescription
    }

    static func statusString(_ status: UNAuthorizationStatus) -> String {
        switch status {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .provisional: return "provisional"
        case .ephemeral: return "ephemeral"
        case .notDetermined: return "notDetermined"
        @unknown default: return "unknown"
        }
    }

    // Show banners/sound even while Endgroove is in the foreground
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound, .badge])
    }

    // Route deep link when the user taps a push notification
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        if let deepLink = userInfo["deepLink"] as? String,
           let url = URL(string: deepLink) {
            DispatchQueue.main.async {
                NotificationCenter.default.post(
                    name: .endgrooveAPNsDeepLink,
                    object: nil,
                    userInfo: ["url": url]
                )
            }
        }
        completionHandler()
    }
}

final class EndgrooveAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        EndgroovePushManager.shared.configure()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        EndgroovePushManager.shared.didRegisterForRemoteNotifications(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        EndgroovePushManager.shared.didFailToRegisterForRemoteNotifications(error: error)
    }

    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        if UIDevice.current.userInterfaceIdiom == .pad {
            return .all
        }
        return .allButUpsideDown
    }
}

@main
struct EndgrooveApp: App {
    @UIApplicationDelegateAdaptor(EndgrooveAppDelegate.self) private var appDelegate
    @StateObject private var navigator = EndgrooveNavigator()

    var body: some Scene {
        WindowGroup {
            ContentView(navigator: navigator)
                .preferredColorScheme(.dark)
                .background(Color(hex: 0x0C0C0F).ignoresSafeArea())
                .onOpenURL { url in
                    navigator.handleIncomingURL(url)
                }
                .onReceive(NotificationCenter.default.publisher(for: .endgrooveAPNsDeepLink)) { note in
                    if let url = note.userInfo?["url"] as? URL {
                        navigator.handleIncomingURL(url)
                    }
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
