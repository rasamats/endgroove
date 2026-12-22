import Foundation

struct EndgrooveWidgetRecord: Codable, Equatable {
    let albumId: String
    let title: String
    let artist: String
    let year: String
    let updatedAt: Date

    static let empty = EndgrooveWidgetRecord(
        albumId: "",
        title: "Open Endgroove",
        artist: "Scan or add a vinyl record",
        year: "",
        updatedAt: .distantPast
    )
}

enum SharedCrateStore {
    static let appGroupId = "group.app.endgroove.ios"
    static let lastRecordKey = "endgroove_widget_last_record_v1"

    static var defaults: UserDefaults {
        UserDefaults(suiteName: appGroupId) ?? .standard
    }

    static func saveLastRecord(albumId: String, title: String, artist: String, year: String) {
        let rec = EndgrooveWidgetRecord(
            albumId: albumId,
            title: title,
            artist: artist,
            year: year,
            updatedAt: Date()
        )
        if let data = try? JSONEncoder().encode(rec) {
            defaults.set(data, forKey: lastRecordKey)
        }
    }

    static func loadLastRecord() -> EndgrooveWidgetRecord {
        guard let data = defaults.data(forKey: lastRecordKey),
              let rec = try? JSONDecoder().decode(EndgrooveWidgetRecord.self, from: data),
              !rec.title.isEmpty else {
            return .empty
        }
        return rec
    }
}
