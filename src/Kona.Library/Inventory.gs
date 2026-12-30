package Kona.Library

import System
import System.Collections.Generic
import System.IO
import System.Text.Json

/// The first inventory record: the format version and the scanned root.
data class ScanHeader(Type string, SchemaVersion int32, Root string)

data class ScanError(Type string, Path string, Message string)

/// The last inventory record. Its absence means the scan did not finish.
data class ScanSummary(
    Type string,
    Tracks int32,
    Unreadable int32,
    DirectoryErrors int32,
    OtherFiles int32,
    SkippedEntries int32
)

/// One readable audio file. Paths are relative to the scanned root.
data class Track(
    Type string,
    Path string,
    Format string,
    Bytes int64,
    Title string?,
    Artist string?,
    Album string?,
    AlbumArtist string?,
    Genre string?,
    Year uint32,
    TrackNumber uint32,
    DiscNumber uint32,
    DurationSeconds float64,
    BitrateKbps int32,
    SampleRateHz int32,
    Channels int32,
    BitsPerSample int32,
    Codec string?,
    Artwork string?,
    Sidecar string?,
    LowBitrateReview bool,
    ParserWarning bool
)

/// JSON settings for inventory records: camelCase, one record per line.
class InventoryJson {
    shared {
        let Options JsonSerializerOptions = CreateOptions()

        func CreateOptions() JsonSerializerOptions {
            let options = JsonSerializerOptions()
            options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase
            return options
        }

        func Serialize(record object) string {
            return JsonSerializer.Serialize(record, record.GetType(), Options)
        }
    }
}

class InventoryReader {
    shared {
        /// The library folder recorded in an inventory's header.
        func Root(path string) string {
            using let reader = StreamReader(path)
            let first = reader.ReadLine() ?? throw InvalidDataException("The inventory is empty.")
            using let doc = JsonDocument.Parse(first)
            return doc.RootElement.GetProperty("root").GetString() ?? throw InvalidDataException("The inventory has no root.")
        }

        /// The track records of a finished inventory. Throws InvalidDataException
        /// when the inventory has no header or no final summary.
        func Tracks(path string) List[Track] {
            let tracks = List[Track]()
            var header = false
            var summary = false
            let options = JsonSerializerOptions()
            options.PropertyNameCaseInsensitive = true
            for line in File.ReadLines(path) {
                if String.IsNullOrWhiteSpace(line) {
                    continue
                }
                using let doc = JsonDocument.Parse(line)
                let kind = doc.RootElement.GetProperty("type").GetString()
                if !header {
                    if kind != "header" {
                        throw InvalidDataException("Expected a Kona inventory header.")
                    }
                    header = true
                } else if kind == "summary" {
                    summary = true
                } else if kind == "track" {
                    tracks.Add(doc.RootElement.Deserialize[Track](options) ?? throw InvalidDataException("Unreadable track record."))
                }
            }
            if !summary {
                throw InvalidDataException("Missing final scan summary; the inventory is incomplete.")
            }
            return tracks
        }
    }
}
