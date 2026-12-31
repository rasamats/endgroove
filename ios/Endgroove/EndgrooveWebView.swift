import AVFoundation
import AuthenticationServices
import CoreLocation
import SafariServices
import Security
import SwiftUI
import UIKit
import UserNotifications
import Vision
import WebKit
import WidgetKit
#if canImport(ShazamKit)
import ShazamKit
#endif

/// WKWebView subclass that continuously suppresses iOS 26 Liquid Glass scroll-edge blur
/// across layout passes, rotation, safe-area changes, and WebKit pocket re-attachment.
final class EndgrooveWKWebView: WKWebView {
    override func layoutSubviews() {
        super.layoutSubviews()
        EndgrooveWebView.suppressScrollEdgeEffects(on: self)
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        EndgrooveWebView.suppressScrollEdgeEffects(on: self)
    }

    override func didAddSubview(_ subview: UIView) {
        super.didAddSubview(subview)
        EndgrooveWebView.hideScrollPocketViewIfNeeded(subview)
    }
}

struct EndgrooveWebView: UIViewRepresentable {
    @ObservedObject var navigator: EndgrooveNavigator
    @Binding var estimatedProgress: Double
    @Binding var isLoading: Bool
    @Binding var isOffline: Bool
    let reloadTrigger: Int
    let offlineTrigger: Int

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()

        let contentController = WKUserContentController()
        contentController.add(context.coordinator, name: "EndgrooveiOS")
        config.userContentController = contentController

        let webView = EndgrooveWKWebView(frame: .zero, configuration: config)
        webView.backgroundColor = UIColor(red: 12/255, green: 12/255, blue: 15/255, alpha: 1)
        webView.isOpaque = true
        webView.scrollView.backgroundColor = webView.backgroundColor
        webView.scrollView.delegate = context.coordinator
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceHorizontal = false
        webView.scrollView.bouncesZoom = false
        webView.scrollView.minimumZoomScale = 1.0
        webView.scrollView.maximumZoomScale = 1.0
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        Self.suppressScrollEdgeEffects(on: webView)
        webView.allowsBackForwardNavigationGestures = true
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator

        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0"
        let deviceTag = UIDevice.current.userInterfaceIdiom == .pad ? " iPad" : ""
        webView.customUserAgent = (webView.value(forKey: "userAgent") as? String ?? "Mozilla/5.0") + " EndgrooveiOS/\(version)\(deviceTag)"

        context.coordinator.observe(webView: webView)
        context.coordinator.webView = webView

        let initialURL = navigator.pendingURL ?? EndgrooveNavigator.baseURL
        context.coordinator.lastRequestedURL = initialURL
        navigator.pendingURL = nil
        webView.load(URLRequest(url: initialURL))

        return webView
    }

    static func hideScrollPocketViewIfNeeded(_ view: UIView) {
        let cls = NSStringFromClass(type(of: view))
        if cls.contains("ScrollPocket") || cls.contains("ScrollEdgeEffect") {
            view.isHidden = true
            view.alpha = 0
        }
    }

    static func suppressScrollEdgeEffects(on webView: WKWebView) {
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.automaticallyAdjustsScrollIndicatorInsets = false
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            webView.scrollView.topEdgeEffect.isHidden = true
            webView.scrollView.bottomEdgeEffect.isHidden = true
            webView.scrollView.leftEdgeEffect.isHidden = true
            webView.scrollView.rightEdgeEffect.isHidden = true
        }
        #endif
        // Runtime KVC fallback so iOS 26 Liquid Glass scroll-edge blur is suppressed even when built with Xcode 16
        for edgeKey in ["topEdgeEffect", "bottomEdgeEffect", "leftEdgeEffect", "rightEdgeEffect"] {
            if webView.scrollView.responds(to: NSSelectorFromString(edgeKey)),
               let effect = webView.scrollView.value(forKey: edgeKey) as? NSObject {
                if effect.responds(to: NSSelectorFromString("setHidden:")) {
                    effect.setValue(true, forKey: "hidden")
                }
            }
        }
        // Hide any internal WebKit/UIKit ScrollPocket or ScrollEdgeEffect container views re-attached during layout
        for subview in webView.subviews {
            hideScrollPocketViewIfNeeded(subview)
        }
        for subview in webView.scrollView.subviews {
            hideScrollPocketViewIfNeeded(subview)
        }
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        Self.suppressScrollEdgeEffects(on: webView)
        if let deepURL = navigator.pendingURL {
            context.coordinator.lastRequestedURL = deepURL
            isOffline = false
            webView.load(URLRequest(url: deepURL))
            DispatchQueue.main.async {
                navigator.pendingURL = nil
            }
        }

        if reloadTrigger != context.coordinator.lastReloadTrigger {
            context.coordinator.lastReloadTrigger = reloadTrigger
            let target = context.coordinator.lastRequestedURL ?? EndgrooveNavigator.baseURL
            webView.load(URLRequest(url: target))
        }

        if offlineTrigger != context.coordinator.lastOfflineTrigger {
            context.coordinator.lastOfflineTrigger = offlineTrigger
            context.coordinator.loadOfflineFallback()
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "EndgrooveiOS")
        coordinator.progressObservation?.invalidate()
        coordinator.loadingObservation?.invalidate()
        if let obs = coordinator.apnsTokenObserver {
            NotificationCenter.default.removeObserver(obs)
            coordinator.apnsTokenObserver = nil
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, ASWebAuthenticationPresentationContextProviding, CLLocationManagerDelegate, UIScrollViewDelegate {
        private lazy var locationManager: CLLocationManager = {
            let mgr = CLLocationManager()
            mgr.desiredAccuracy = kCLLocationAccuracyHundredMeters
            mgr.delegate = self
            return mgr
        }()
        private var pendingLocationRequest = false
        private let hapticLight = UIImpactFeedbackGenerator(style: .light)
        private let hapticMedium = UIImpactFeedbackGenerator(style: .medium)
        private let hapticHeavy = UIImpactFeedbackGenerator(style: .heavy)
        private let hapticSelection = UISelectionFeedbackGenerator()
        private let hapticNotification = UINotificationFeedbackGenerator()
        var parent: EndgrooveWebView
        private var authSession: ASWebAuthenticationSession?
        weak var webView: WKWebView?
        var progressObservation: NSKeyValueObservation?
        var loadingObservation: NSKeyValueObservation?
        var lastRequestedURL: URL?
        var lastReloadTrigger: Int = 0
        var lastOfflineTrigger: Int = 0
        var apnsTokenObserver: NSObjectProtocol?
        private static var egShazamDelegateKey: UInt8 = 0

        init(parent: EndgrooveWebView) {
            self.parent = parent
            super.init()
            self.apnsTokenObserver = NotificationCenter.default.addObserver(
                forName: .endgrooveAPNsTokenUpdated,
                object: nil,
                queue: .main
            ) { [weak self] note in
                guard let token = note.userInfo?["token"] as? String, !token.isEmpty else { return }
                let env = note.userInfo?["environment"] as? String ?? EndgroovePushManager.shared.apnsEnvironment
                self?.emitApnsTokenToWeb(token: token, environment: env)
            }
        }

        deinit {
            if let obs = apnsTokenObserver {
                NotificationCenter.default.removeObserver(obs)
            }
        }

        func observe(webView: WKWebView) {
            progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] view, _ in
                DispatchQueue.main.async {
                    self?.parent.estimatedProgress = view.estimatedProgress
                }
            }
            loadingObservation = webView.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
                DispatchQueue.main.async {
                    self?.parent.isLoading = view.isLoading
                }
            }
        }

        func loadOfflineFallback() {
            guard let webView else { return }
            if let offlineURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "offline") {
                webView.loadFileURL(offlineURL, allowingReadAccessTo: offlineURL.deletingLastPathComponent())
            }
        }

        // MARK: - UIScrollViewDelegate (Lock native page zoom; sleeve lightbox uses its own JS pinch-zoom)

        func viewForZooming(in scrollView: UIScrollView) -> UIView? {
            return nil
        }

        // MARK: - WKNavigationDelegate

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }

            let scheme = url.scheme?.lowercased() ?? ""

            if scheme == "mailto" || scheme == "tel" {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }

            if scheme == "data" {
                handleDataURL(url)
                decisionHandler(.cancel)
                return
            }

            if scheme == "file" {
                decisionHandler(.allow)
                return
            }

            if scheme != "http" && scheme != "https" {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }

            if isOAuthURL(url) {
                startOAuthSession(url: url)
                decisionHandler(.cancel)
                return
            }

            if EndgrooveNavigator.isEndgrooveHost(url.host) {
                lastRequestedURL = url
                decisionHandler(.allow)
                return
            }

            // External links: open streaming apps natively via Universal Links; other web links in Safari sheet
            if navigationAction.navigationType == .linkActivated || navigationAction.targetFrame == nil {
                if isStreamingAppURL(url) {
                    UIApplication.shared.open(url)
                } else {
                    presentSafari(url: url)
                }
                decisionHandler(.cancel)
                return
            }

            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            EndgrooveWebView.suppressScrollEdgeEffects(on: webView)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            EndgrooveWebView.suppressScrollEdgeEffects(on: webView)
            if let url = webView.url, url.absoluteString != "about:blank" {
                parent.isOffline = false
                if let token = EndgroovePushManager.shared.currentDeviceToken, !token.isEmpty {
                    emitApnsTokenToWeb(token: token, environment: EndgroovePushManager.shared.apnsEnvironment)
                }
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let nsError = error as NSError
            if nsError.code == NSURLErrorCancelled { return }
            if let failing = nsError.userInfo[NSURLErrorFailingURLStringErrorKey] as? String,
               failing.hasPrefix("file://") {
                return
            }
            DispatchQueue.main.async {
                self.parent.isOffline = true
            }
        }

        // MARK: - WKUIDelegate

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            DispatchQueue.main.async {
                guard let presenter = Self.topViewController() else {
                    completionHandler()
                    return
                }
                let alert = UIAlertController(title: "Endgroove", message: message, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
                    completionHandler()
                })
                presenter.present(alert, animated: true)
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            DispatchQueue.main.async {
                guard let presenter = Self.topViewController() else {
                    completionHandler(false)
                    return
                }
                let alert = UIAlertController(title: "Endgroove", message: message, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
                    completionHandler(false)
                })
                alert.addAction(UIAlertAction(title: "Confirm", style: .destructive) { _ in
                    completionHandler(true)
                })
                presenter.present(alert, animated: true)
            }
        }

        @available(iOS 15.0, *)
        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKPermissionDecision) -> Void
        ) {
            if EndgrooveNavigator.isEndgrooveHost(origin.host) || origin.protocol == "file" {
                decisionHandler(.grant)
            } else {
                decisionHandler(.prompt)
            }
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url {
                if isOAuthURL(url) {
                    startOAuthSession(url: url)
                } else if EndgrooveNavigator.isEndgrooveHost(url.host) {
                    webView.load(URLRequest(url: url))
                } else if isStreamingAppURL(url) {
                    UIApplication.shared.open(url)
                } else {
                    presentSafari(url: url)
                }
            }
            return nil
        }

        // MARK: - WKScriptMessageHandler (window.webkit.messageHandlers.EndgrooveiOS)

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any],
                  let action = body["action"] as? String else { return }

            switch action {
            case "share":
                var items: [Any] = []
                if let text = body["text"] as? String, !text.isEmpty {
                    items.append(text)
                }
                if let urlStr = body["url"] as? String, let url = URL(string: urlStr) {
                    items.append(url)
                }
                if !items.isEmpty {
                    presentActivitySheet(items: items)
                }
            case "saveAndShareFile":
                guard let filename = body["filename"] as? String,
                      let base64 = body["base64Data"] as? String,
                      let data = Data(base64Encoded: base64) else { return }
                let safeName = filename.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
                let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
                try? data.write(to: tmpURL)
                presentActivitySheet(items: [tmpURL])
            case "prepareHaptic":
                DispatchQueue.main.async { [weak self] in
                    self?.hapticLight.prepare()
                    self?.hapticMedium.prepare()
                    self?.hapticSelection.prepare()
                    self?.hapticNotification.prepare()
                }
            case "haptic":
                let style = (body["style"] as? String ?? "light").lowercased()
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    switch style {
                    case "success":
                        self.hapticNotification.prepare()
                        self.hapticNotification.notificationOccurred(.success)
                    case "warning":
                        self.hapticNotification.prepare()
                        self.hapticNotification.notificationOccurred(.warning)
                    case "error":
                        self.hapticNotification.prepare()
                        self.hapticNotification.notificationOccurred(.error)
                    case "selection":
                        self.hapticSelection.prepare()
                        self.hapticSelection.selectionChanged()
                    case "medium":
                        if #available(iOS 13.0, *) {
                            self.hapticMedium.impactOccurred(intensity: 1.0)
                        } else {
                            self.hapticMedium.impactOccurred()
                        }
                        self.hapticMedium.prepare()
                    case "heavy":
                        self.hapticHeavy.prepare()
                        if #available(iOS 13.0, *) {
                            self.hapticHeavy.impactOccurred(intensity: 1.0)
                        } else {
                            self.hapticHeavy.impactOccurred()
                        }
                    default:
                        if #available(iOS 13.0, *) {
                            self.hapticLight.impactOccurred(intensity: 1.0)
                        } else {
                            self.hapticLight.impactOccurred()
                        }
                        self.hapticLight.prepare()
                    }
                }
            case "updateWidget":
                let albumId = body["albumId"] as? String ?? ""
                let title = body["title"] as? String ?? ""
                let artist = body["artist"] as? String ?? ""
                let year = body["year"] as? String ?? ""
                if !title.isEmpty {
                    SharedCrateStore.saveLastRecord(albumId: albumId, title: title, artist: artist, year: year)
                    if #available(iOS 14.0, *) {
                        WidgetCenter.shared.reloadAllTimelines()
                    }
                }
            case "setSecret":
                guard let key = body["key"] as? String, !key.isEmpty else { return }
                let value = body["value"] as? String ?? ""
                if value.isEmpty {
                    Self.deleteKeychainSecret(key: key)
                } else {
                    Self.saveKeychainSecret(key: key, value: value)
                }
            case "getSecret":
                guard let key = body["key"] as? String, !key.isEmpty else { return }
                let callbackId = body["callbackId"] as? String ?? ""
                let value = Self.readKeychainSecret(key: key) ?? ""
                if !callbackId.isEmpty,
                   let idData = try? JSONSerialization.data(withJSONObject: [callbackId, value]),
                   let argsJson = String(data: idData, encoding: .utf8) {
                    DispatchQueue.main.async { [weak self] in
                        self?.webView?.evaluateJavaScript("window.__endgrooveNativeSecretCallback && window.__endgrooveNativeSecretCallback.apply(null, \(argsJson));", completionHandler: nil)
                    }
                }
            case "deleteSecret":
                guard let key = body["key"] as? String, !key.isEmpty else { return }
                Self.deleteKeychainSecret(key: key)
            case "requestLocation":
                DispatchQueue.main.async { [weak self] in
                    self?.requestCurrentLocation()
                }
            case "getAudioRoute":
                DispatchQueue.main.async { [weak self] in
                    self?.reportAudioRoute()
                }
            case "visionAnalyze":
                let callbackId = body["callbackId"] as? String ?? ""
                let imageBase64 = body["imageBase64"] as? String ?? ""
                let mode = body["mode"] as? String ?? "cover"
                self.analyzeImageWithVision(callbackId: callbackId, imageBase64: imageBase64, mode: mode)
            case "shazamRecognize":
                let callbackId = body["callbackId"] as? String ?? ""
                let audioBase64 = body["audioBase64"] as? String ?? ""
                self.recognizeAudioWithShazam(callbackId: callbackId, audioBase64: audioBase64)
            case "requestPushPermission":
                let callbackId = body["callbackId"] as? String ?? ""
                EndgroovePushManager.shared.requestPermission { [weak self] granted, status in
                    self?.emitPushCallbackToWeb(callbackId: callbackId, payload: [
                        "granted": granted,
                        "status": status,
                        "token": EndgroovePushManager.shared.currentDeviceToken ?? "",
                        "environment": EndgroovePushManager.shared.apnsEnvironment
                    ])
                }
            case "setBadge":
                let count = max(0, body["count"] as? Int ?? 0)
                DispatchQueue.main.async {
                    if #available(iOS 16.0, *) {
                        UNUserNotificationCenter.current().setBadgeCount(count) { _ in }
                    } else {
                        UIApplication.shared.applicationIconBadgeNumber = count
                    }
                }
            case "getPushStatus":
                let callbackId = body["callbackId"] as? String ?? ""
                EndgroovePushManager.shared.getAuthorizationStatus { [weak self] status in
                    self?.emitPushCallbackToWeb(callbackId: callbackId, payload: [
                        "status": status,
                        "token": EndgroovePushManager.shared.currentDeviceToken ?? "",
                        "environment": EndgroovePushManager.shared.apnsEnvironment
                    ])
                }
            default:
                break
            }
        }

        // MARK: - CoreLocation & Audio Route (Record Store Mode)

        private func requestCurrentLocation() {
            pendingLocationRequest = true
            let status: CLAuthorizationStatus
            if #available(iOS 14.0, *) {
                status = locationManager.authorizationStatus
            } else {
                status = CLLocationManager.authorizationStatus()
            }
            switch status {
            case .notDetermined:
                locationManager.requestWhenInUseAuthorization()
            case .authorizedWhenInUse, .authorizedAlways:
                locationManager.requestLocation()
            case .denied, .restricted:
                pendingLocationRequest = false
                emitLocationToWeb(payload: ["ok": false, "error": "Location access denied. Enable Location While Using in iOS Settings."])
            @unknown default:
                pendingLocationRequest = false
                emitLocationToWeb(payload: ["ok": false, "error": "Location unavailable."])
            }
        }

        func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
            guard pendingLocationRequest else { return }
            let status: CLAuthorizationStatus
            if #available(iOS 14.0, *) {
                status = manager.authorizationStatus
            } else {
                status = CLLocationManager.authorizationStatus()
            }
            if status == .authorizedWhenInUse || status == .authorizedAlways {
                manager.requestLocation()
            } else if status == .denied || status == .restricted {
                pendingLocationRequest = false
                emitLocationToWeb(payload: ["ok": false, "error": "Location access denied."])
            }
        }

        func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
            pendingLocationRequest = false
            guard let loc = locations.last else {
                emitLocationToWeb(payload: ["ok": false, "error": "No location fix returned."])
                return
            }
            emitLocationToWeb(payload: [
                "ok": true,
                "lat": loc.coordinate.latitude,
                "lng": loc.coordinate.longitude,
                "accuracy": loc.horizontalAccuracy
            ])
        }

        func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
            pendingLocationRequest = false
            emitLocationToWeb(payload: ["ok": false, "error": error.localizedDescription])
        }

        private func emitLocationToWeb(payload: [String: Any]) {
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript("window.endgrooveNativeLocation && window.endgrooveNativeLocation(\(json));", completionHandler: nil)
            }
        }

        private func reportAudioRoute() {
            let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
            let headphoneTypes: Set<AVAudioSession.Port> = [
                .headphones,
                .bluetoothA2DP,
                .bluetoothHFP,
                .bluetoothLE,
                .usbAudio,
                .airPlay
            ]
            let connected = outputs.contains { headphoneTypes.contains($0.portType) }
            let routeName = outputs.first?.portName ?? "Speaker"
            let payload: [String: Any] = [
                "headphonesConnected": connected,
                "routeName": routeName
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript("window.endgrooveNativeAudioRoute && window.endgrooveNativeAudioRoute(\(json));", completionHandler: nil)
            }
        }

        private func emitApnsTokenToWeb(token: String, environment: String) {
            let payload: [String: Any] = [
                "token": token,
                "environment": environment
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript("window.__endgrooveOnApnsToken && window.__endgrooveOnApnsToken(\(json));", completionHandler: nil)
            }
        }

        private func emitPushCallbackToWeb(callbackId: String, payload: [String: Any]) {
            guard !callbackId.isEmpty,
                  let data = try? JSONSerialization.data(withJSONObject: [callbackId, payload]),
                  let argsJson = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript("window.__endgrooveNativePushCallback && window.__endgrooveNativePushCallback.apply(null, \(argsJson));", completionHandler: nil)
            }
        }

        // MARK: - Helpers

        private func isOAuthURL(_ url: URL) -> Bool {
            let host = url.host?.lowercased() ?? ""
            let path = url.path.lowercased()
            let query = url.query?.lowercased() ?? ""

            if host.contains("accounts.google.com")
                || host.contains("appleid.apple.com")
                || (host.contains("facebook.com") && path.contains("oauth"))
                || (host.contains("discogs.com") && path.contains("oauth")) {
                return true
            }
            if EndgrooveNavigator.isEndgrooveHost(host) && path.hasPrefix("/.netlify/identity/authorize") {
                return true
            }
            if EndgrooveNavigator.isEndgrooveHost(host)
                && (path.hasPrefix("/.netlify/functions/auth") || path.hasPrefix("/.netlify/functions/discogs-oauth"))
                && query.contains("action=start") {
                return true
            }
            return false
        }

        private func handleDataURL(_ url: URL) {
            let raw = url.absoluteString
            guard let commaIdx = raw.firstIndex(of: ",") else { return }
            let header = String(raw[raw.index(raw.startIndex, offsetBy: 5)..<commaIdx])
            let payload = String(raw[raw.index(after: commaIdx)...])
            let mime = header.split(separator: ";").first.map(String.init) ?? "application/octet-stream"
            let ext = mime.contains("csv") ? ".csv" : (mime.contains("png") ? ".png" : ".txt")

            let data: Data?
            if header.contains(";base64") {
                data = Data(base64Encoded: payload)
            } else {
                data = payload.removingPercentEncoding?.data(using: .utf8)
            }
            guard let fileData = data else { return }
            let tmpURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("endgroove_export_\(Int(Date().timeIntervalSince1970))\(ext)")
            try? fileData.write(to: tmpURL)
            presentActivitySheet(items: [tmpURL])
        }

        private func isStreamingAppURL(_ url: URL) -> Bool {
            let host = (url.host ?? "").lowercased()
            return host == "music.apple.com"
                || host.hasSuffix(".music.apple.com")
                || host == "open.spotify.com"
                || host == "spotify.com"
                || host == "tidal.com"
                || host == "listen.tidal.com"
                || host == "youtube.com"
                || host == "www.youtube.com"
                || host == "m.youtube.com"
                || host == "youtu.be"
        }

        private func startOAuthSession(url: URL) {
            var targetURL = url
            if EndgrooveNavigator.isEndgrooveHost(url.host),
               var comps = URLComponents(url: url, resolvingAgainstBaseURL: false) {
                var items = comps.queryItems ?? []
                if !items.contains(where: { $0.name == "ios_oauth" }) {
                    items.append(URLQueryItem(name: "ios_oauth", value: "1"))
                }
                if comps.path.lowercased().hasPrefix("/.netlify/identity/authorize"),
                   let scheme = comps.scheme, let host = comps.host {
                    let provider = items.first(where: { $0.name.lowercased() == "provider" })?.value ?? "google"
                    var bounce = URLComponents()
                    bounce.scheme = scheme
                    bounce.host = host
                    bounce.path = "/.netlify/functions/auth"
                    bounce.queryItems = [
                        URLQueryItem(name: "action", value: "ios_identity_start"),
                        URLQueryItem(name: "provider", value: provider),
                        URLQueryItem(name: "ios_oauth", value: "1")
                    ]
                    if let bounceURL = bounce.url {
                        targetURL = bounceURL
                        comps = bounce
                        items = bounce.queryItems ?? []
                    }
                }
                comps.queryItems = items
                if let updated = comps.url {
                    targetURL = updated
                }
            }
            DispatchQueue.main.async {
                let session = ASWebAuthenticationSession(
                    url: targetURL,
                    callbackURLScheme: "endgroove"
                ) { [weak self] callbackURL, _ in
                    guard let self else { return }
                    self.authSession = nil
                    if let callbackURL {
                        self.parent.navigator.handleIncomingURL(callbackURL)
                    }
                }
                session.presentationContextProvider = self
                session.prefersEphemeralWebBrowserSession = false
                self.authSession = session
                session.start()
            }
        }

        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            if let win = webView?.window {
                return win
            }
            if let win = Self.topViewController()?.view.window {
                return win
            }
            return ASPresentationAnchor()
        }

        private func presentSafari(url: URL) {
            DispatchQueue.main.async {
                guard let presenter = Self.topViewController() else { return }
                let safari = SFSafariViewController(url: url)
                safari.preferredBarTintColor = UIColor(red: 12/255, green: 12/255, blue: 15/255, alpha: 1)
                safari.preferredControlTintColor = UIColor(red: 245/255, green: 158/255, blue: 11/255, alpha: 1)
                safari.dismissButtonStyle = .close
                presenter.present(safari, animated: true)
            }
        }

        private func presentActivitySheet(items: [Any]) {
            DispatchQueue.main.async {
                guard let presenter = Self.topViewController() else { return }
                let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
                if let popover = sheet.popoverPresentationController {
                    popover.sourceView = presenter.view
                    popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
                }
                presenter.present(sheet, animated: true)
            }
        }

        private static let keychainService = "app.endgroove.ios.secrets"

        private static func saveKeychainSecret(key: String, value: String) {
            guard let data = value.data(using: .utf8) else { return }
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: keychainService,
                kSecAttrAccount as String: key
            ]
            SecItemDelete(query as CFDictionary)
            var attrs = query
            attrs[kSecValueData as String] = data
            attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(attrs as CFDictionary, nil)
        }

        private static func readKeychainSecret(key: String) -> String? {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: keychainService,
                kSecAttrAccount as String: key,
                kSecReturnData as String: true,
                kSecMatchLimit as String: kSecMatchLimitOne
            ]
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            guard status == errSecSuccess, let data = item as? Data else { return nil }
            return String(data: data, encoding: .utf8)
        }

        private static func deleteKeychainSecret(key: String) {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: keychainService,
                kSecAttrAccount as String: key
            ]
            SecItemDelete(query as CFDictionary)
        }

        private static func topViewController() -> UIViewController? {
            guard let scene = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive }),
                  let root = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController else {
                return nil
            }
            var top = root
            while let presented = top.presentedViewController {
                top = presented
            }
            return top
        }

        // MARK: - Native On-Device Vision (Barcode + Label OCR) & ShazamKit

        private func emitNativeCallback(fnName: String, callbackId: String, payload: [String: Any]) {
            guard !callbackId.isEmpty,
                  let data = try? JSONSerialization.data(withJSONObject: [callbackId, payload]),
                  let argsJson = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript(
                    "window.\(fnName) && window.\(fnName).apply(null, \(argsJson));",
                    completionHandler: nil
                )
            }
        }

        private func analyzeImageWithVision(callbackId: String, imageBase64: String, mode: String) {
            guard !callbackId.isEmpty else { return }
            let rawB64: String
            if let commaIdx = imageBase64.firstIndex(of: ",") {
                rawB64 = String(imageBase64[imageBase64.index(after: commaIdx)...])
            } else {
                rawB64 = imageBase64
            }
            guard let imgData = Data(base64Encoded: rawB64, options: .ignoreUnknownCharacters),
                  let uiImage = UIImage(data: imgData),
                  let cgImage = uiImage.cgImage else {
                emitNativeCallback(fnName: "__endgrooveNativeVisionCallback", callbackId: callbackId, payload: ["ok": false, "barcode": "", "textLines": [], "catalogCandidates": []])
                return
            }

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self = self else { return }
                var detectedBarcode = ""
                var textLines: [String] = []
                var requests: [VNRequest] = []

                let barcodeReq = VNDetectBarcodesRequest { req, _ in
                    if let results = req.results as? [VNBarcodeObservation] {
                        for obs in results {
                            if let payload = obs.payloadStringValue {
                                let digits = payload.filter { $0.isNumber }
                                if digits.count >= 8 && digits.count <= 14 {
                                    detectedBarcode = digits
                                    break
                                }
                            }
                        }
                    }
                }
                barcodeReq.symbologies = [.ean13, .ean8, .upce, .code128, .code39, .itf14]
                requests.append(barcodeReq)

                if mode == "pressing" || mode == "label" || mode == "cover" {
                    let textReq = VNRecognizeTextRequest { req, _ in
                        if let results = req.results as? [VNRecognizedTextObservation] {
                            textLines = results.compactMap { $0.topCandidates(1).first?.string.trimmingCharacters(in: .whitespacesAndNewlines) }
                                .filter { !$0.isEmpty }
                                .prefix(20)
                                .map { String($0) }
                        }
                    }
                    textReq.recognitionLevel = .accurate
                    textReq.usesLanguageCorrection = false
                    requests.append(textReq)
                }

                let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
                try? handler.perform(requests)

                // Extract likely vinyl catalog numbers (e.g. BLP 1595, SD 8236, SHVL 804, CS 8163)
                var catalogCandidates: [String] = []
                if let regex = try? NSRegularExpression(pattern: "\\b([A-Z]{1,5}[-\\s]?\\d{3,6}[A-Z]?)\\b", options: []) {
                    for line in textLines {
                        let upper = line.uppercased()
                        let range = NSRange(upper.startIndex..., in: upper)
                        for match in regex.matches(in: upper, options: [], range: range) {
                            if let r = Range(match.range(at: 1), in: upper) {
                                let cand = String(upper[r]).trimmingCharacters(in: .whitespaces)
                                if !cand.hasPrefix("33") && !cand.hasPrefix("45") && !catalogCandidates.contains(cand) {
                                    catalogCandidates.append(cand)
                                }
                            }
                        }
                    }
                }

                self.emitNativeCallback(
                    fnName: "__endgrooveNativeVisionCallback",
                    callbackId: callbackId,
                    payload: [
                        "ok": true,
                        "barcode": detectedBarcode,
                        "textLines": textLines,
                        "catalogCandidates": Array(catalogCandidates.prefix(4))
                    ]
                )
            }
        }

        private func recognizeAudioWithShazam(callbackId: String, audioBase64: String) {
            guard !callbackId.isEmpty else { return }
            #if canImport(ShazamKit)
            let rawB64: String
            if let commaIdx = audioBase64.firstIndex(of: ",") {
                rawB64 = String(audioBase64[audioBase64.index(after: commaIdx)...])
            } else {
                rawB64 = audioBase64
            }
            guard let audioData = Data(base64Encoded: rawB64, options: .ignoreUnknownCharacters), !audioData.isEmpty else {
                emitNativeCallback(fnName: "__endgrooveNativeShazamCallback", callbackId: callbackId, payload: ["matched": false])
                return
            }

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self = self else { return }
                let tmpUrl = FileManager.default.temporaryDirectory.appendingPathComponent("eg_shazam_\(UUID().uuidString).m4a")
                do {
                    try audioData.write(to: tmpUrl)
                    defer { try? FileManager.default.removeItem(at: tmpUrl) }
                    let audioFile = try AVAudioFile(forReading: tmpUrl)
                    let generator = SHSignatureGenerator()
                    let frameCapacity: AVAudioFrameCount = 8192
                    guard let buffer = AVAudioPCMBuffer(pcmFormat: audioFile.processingFormat, frameCapacity: frameCapacity) else {
                        self.emitNativeCallback(fnName: "__endgrooveNativeShazamCallback", callbackId: callbackId, payload: ["matched": false])
                        return
                    }
                    while audioFile.framePosition < audioFile.length {
                        try audioFile.read(into: buffer)
                        if buffer.frameLength == 0 { break }
                        try generator.append(buffer, at: nil)
                    }
                    let signature = generator.signature()
                    let session = SHSession()
                    let bridgeDelegate = EndgrooveShazamDelegate { [weak self] payload in
                        self?.emitNativeCallback(fnName: "__endgrooveNativeShazamCallback", callbackId: callbackId, payload: payload)
                    }
                    session.delegate = bridgeDelegate
                    objc_setAssociatedObject(session, &Coordinator.egShazamDelegateKey, bridgeDelegate, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
                    session.match(signature)
                } catch {
                    self.emitNativeCallback(fnName: "__endgrooveNativeShazamCallback", callbackId: callbackId, payload: ["matched": false])
                }
            }
            #else
            emitNativeCallback(fnName: "__endgrooveNativeShazamCallback", callbackId: callbackId, payload: ["matched": false])
            #endif
        }
    }
}

#if canImport(ShazamKit)
private final class EndgrooveShazamDelegate: NSObject, SHSessionDelegate {
    private let completion: ([String: Any]) -> Void
    private var finished = false

    init(completion: @escaping ([String: Any]) -> Void) {
        self.completion = completion
    }

    func session(_ session: SHSession, didFind match: SHMatch) {
        guard !finished else { return }
        finished = true
        if let item = match.mediaItems.first {
            completion([
                "matched": true,
                "title": item.title ?? "",
                "artist": item.artist ?? "",
                "album": item.subtitle ?? "",
                "isrc": item.isrc ?? "",
                "appleMusicUrl": item.appleMusicURL?.absoluteString ?? ""
            ])
        } else {
            completion(["matched": false])
        }
    }

    func session(_ session: SHSession, didNotFindMatchFor signature: SHSignature, error: Error?) {
        guard !finished else { return }
        finished = true
        completion(["matched": false])
    }
}
#endif
