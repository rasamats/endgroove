import SwiftUI

struct ContentView: View {
    @ObservedObject var navigator: EndgrooveNavigator
    @State private var estimatedProgress: Double = 0
    @State private var isLoading: Bool = false
    @State private var isOffline: Bool = false
    @State private var reloadTrigger: Int = 0
    @State private var offlineTrigger: Int = 0

    private let bg = Color(hex: 0x0C0C0F)
    private let amber = Color(hex: 0xF59E0B)
    private let cream = Color(hex: 0xF6F0E6)
    private let muted = Color(hex: 0xA1A1AA)
    private let surface = Color(hex: 0x27272A)

    var body: some View {
        ZStack(alignment: .top) {
            bg.ignoresSafeArea()

            EndgrooveWebView(
                navigator: navigator,
                estimatedProgress: $estimatedProgress,
                isLoading: $isLoading,
                isOffline: $isOffline,
                reloadTrigger: reloadTrigger,
                offlineTrigger: offlineTrigger
            )
            .ignoresSafeArea(edges: [.bottom, .leading, .trailing])
            .suppressScrollEdgeBlur()

            if isLoading && estimatedProgress < 1.0 {
                GeometryReader { proxy in
                    Rectangle()
                        .fill(amber)
                        .frame(width: max(proxy.size.width * 0.1, proxy.size.width * estimatedProgress), height: 3)
                        .animation(.easeOut(duration: 0.15), value: estimatedProgress)
                }
                .frame(height: 3)
                .allowsHitTesting(false)
            }

            if isOffline {
                offlineOverlay
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: isOffline)
    }

    private var offlineOverlay: some View {
        VStack(spacing: 0) {
            Spacer()

            Text("Endgroove")
                .font(.system(size: 28, weight: .bold, design: .serif))
                .foregroundColor(cream)

            Text("No internet connection right now.\nRetry when back online, or open your offline shelf.")
                .font(.system(size: 14))
                .foregroundColor(muted)
                .multilineTextAlignment(.center)
                .padding(.top, 10)
                .padding(.bottom, 24)

            Button {
                isOffline = false
                reloadTrigger += 1
            } label: {
                Text("Retry Connection")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundColor(bg)
                    .frame(maxWidth: .infinity)
                    .frame(height: 46)
                    .background(amber)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            }

            Button {
                isOffline = false
                offlineTrigger += 1
            } label: {
                Text("Open Offline Shelf")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundColor(Color(hex: 0xF4F4F5))
                    .frame(maxWidth: .infinity)
                    .frame(height: 46)
                    .background(surface)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .padding(.top, 12)

            Spacer()
        }
        .padding(28)
        .frame(maxWidth: 420)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(bg.ignoresSafeArea())
    }
}

private extension View {
    @ViewBuilder
    func suppressScrollEdgeBlur() -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            self.scrollEdgeEffectHidden(true, for: .all)
        } else {
            self
        }
        #else
        self
        #endif
    }
}
