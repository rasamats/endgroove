import SwiftUI
import WidgetKit

struct EndgrooveTimelineEntry: TimelineEntry {
    let date: Date
    let record: EndgrooveWidgetRecord
}

struct EndgrooveTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> EndgrooveTimelineEntry {
        EndgrooveTimelineEntry(
            date: Date(),
            record: EndgrooveWidgetRecord(
                albumId: "demo",
                title: "Kind of Blue",
                artist: "Miles Davis",
                year: "1959",
                updatedAt: Date()
            )
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (EndgrooveTimelineEntry) -> Void) {
        completion(EndgrooveTimelineEntry(date: Date(), record: SharedCrateStore.loadLastRecord()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<EndgrooveTimelineEntry>) -> Void) {
        let entry = EndgrooveTimelineEntry(date: Date(), record: SharedCrateStore.loadLastRecord())
        let nextUpdate = Calendar.current.date(byAdding: .minute, value: 30, to: Date()) ?? Date().addingTimeInterval(1800)
        completion(Timeline(entries: [entry], policy: .after(nextUpdate)))
    }
}

struct EndgrooveWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: EndgrooveTimelineEntry

    private let bg = Color(red: 12/255, green: 12/255, blue: 15/255)
    private let surface = Color(red: 28/255, green: 28/255, blue: 32/255)
    private let amber = Color(red: 245/255, green: 158/255, blue: 11/255)
    private let cream = Color(red: 246/255, green: 240/255, blue: 230/255)
    private let muted = Color(red: 161/255, green: 161/255, blue: 170/255)

    private var deepLinkURL: URL {
        if !entry.record.albumId.isEmpty,
           let encoded = entry.record.albumId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
           let url = URL(string: "endgroove://?album=\(encoded)") {
            return url
        }
        return URL(string: "endgroove://")!
    }

    var body: some View {
        Group {
            if family == .systemMedium {
                HStack(spacing: 14) {
                    vinylBadge(size: 62)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("LAST ON SHELF")
                            .font(.system(size: 9, weight: .bold))
                            .tracking(1.1)
                            .foregroundColor(amber)
                        Text(entry.record.title)
                            .font(.system(size: 16, weight: .bold, design: .serif))
                            .foregroundColor(cream)
                            .lineLimit(2)
                        Text(subtitleText)
                            .font(.system(size: 12))
                            .foregroundColor(muted)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .padding(14)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        vinylBadge(size: 36)
                        Spacer()
                        Text("VINYL")
                            .font(.system(size: 8, weight: .bold))
                            .tracking(1.0)
                            .foregroundColor(amber)
                    }
                    Spacer(minLength: 0)
                    Text(entry.record.title)
                        .font(.system(size: 14, weight: .bold, design: .serif))
                        .foregroundColor(cream)
                        .lineLimit(2)
                    Text(subtitleText)
                        .font(.system(size: 11))
                        .foregroundColor(muted)
                        .lineLimit(1)
                }
                .padding(14)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(bg)
        .widgetURL(deepLinkURL)
    }

    private var subtitleText: String {
        if entry.record.year.isEmpty {
            return entry.record.artist
        }
        return "\(entry.record.artist) · \(entry.record.year)"
    }

    private func vinylBadge(size: CGFloat) -> some View {
        ZStack {
            Circle()
                .fill(surface)
                .frame(width: size, height: size)
                .overlay(
                    Circle().stroke(amber.opacity(0.45), lineWidth: 1.5)
                )
            Circle()
                .fill(amber)
                .frame(width: size * 0.34, height: size * 0.34)
            Circle()
                .fill(bg)
                .frame(width: size * 0.1, height: size * 0.1)
        }
    }
}

@main
struct EndgrooveWidget: Widget {
    let kind = "EndgrooveLastRecordWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: EndgrooveTimelineProvider()) { entry in
            EndgrooveWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Endgroove Shelf")
        .description("See the latest vinyl record added or spun on your Endgroove shelf.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
