package Kona.Library

import System
import System.Collections.Generic
import System.IO
import System.Text
import System.Text.Json

/// One labelled count in an audit table.
data class AuditCount(Label string, Tracks int32)

/// The cleanup audit of a finished inventory: totals, formats and findings.
class LibraryAudit {
    prop Tracks int32 { get; private set; }

    prop Bytes int64 { get; private set; }

    prop Unreadable int32 { get; private set; }

    prop DirectoryErrors int32 { get; private set; }

    prop OtherFiles int32 { get; private set; }

    prop SkippedEntries int32 { get; private set; }

    prop Formats List[AuditCount] { get; }

    prop Findings List[AuditCount] { get; }

    init() {
        Formats = List[AuditCount]()
        Findings = List[AuditCount]()
    }

    shared {
        /// Reads an inventory written by `kona scan`. Throws InvalidDataException
        /// (or JsonException) when it is malformed or incomplete.
        func Load(path string) LibraryAudit {
            let audit = LibraryAudit()
            let formats = SortedDictionary[string, int32](StringComparer.Ordinal)
            let textTags = []string{"title", "artist", "album", "albumArtist", "genre"}
            let numericTags = []string{"trackNumber", "year", "discNumber"}
            let missing = Dictionary[string, int32](StringComparer.Ordinal)
            for name in textTags {
                missing.Add(name, 0)
            }
            for name in numericTags {
                missing.Add(name, 0)
            }
            var header = false
            var summary = false
            var tracks = 0
            var unreadable = 0
            var directoryErrors = 0
            var bytes int64 = 0
            var parserWarnings = 0
            var frontCovers = 0
            var otherArtwork = 0
            var sidecarOnly = 0
            var noArtwork = 0
            var lowBitrate = 0
            for line in File.ReadLines(path) {
                using let doc = JsonDocument.Parse(line)
                let row = doc.RootElement
                let kind = row.GetProperty("type").GetString()
                if !header {
                    if kind != "header" || row.GetProperty("schemaVersion").GetInt32() != 1 {
                        throw InvalidDataException("Expected a Kona schema version 1 header.")
                    }
                    header = true
                    continue
                }
                if summary {
                    throw InvalidDataException("Unexpected records after the scan summary.")
                }
                if kind == "summary" {
                    if row.GetProperty("tracks").GetInt32() != tracks || row.GetProperty("unreadable")
                        .GetInt32() != unreadable || row.GetProperty("directoryErrors").GetInt32() != directoryErrors {
                        throw InvalidDataException("Inventory counts do not match the scan summary.")
                    }
                    audit.OtherFiles = row.GetProperty("otherFiles").GetInt32()
                    audit.SkippedEntries = row.GetProperty("skippedEntries").GetInt32()
                    summary = true
                    continue
                }
                if kind == "audioError" {
                    unreadable += 1
                    continue
                }
                if kind == "directoryError" {
                    directoryErrors += 1
                    continue
                }
                if kind != "track" {
                    throw InvalidDataException("Unrecognized inventory record.")
                }

                tracks += 1
                bytes += row.GetProperty("bytes").GetInt64()
                let format = row.GetProperty("format").GetString() ?? throw InvalidDataException("Missing audio format.")
                var count = 0
                formats.TryGetValue(format, &count)
                formats[format] = count + 1
                for name in textTags {
                    if row.GetProperty(name).GetString() == nil {
                        missing[name] += 1
                    }
                }
                for name in numericTags {
                    if row.GetProperty(name).GetUInt32() == 0 {
                        missing[name] += 1
                    }
                }
                let artwork = row.GetProperty("artwork").GetString()
                if artwork == "front" {
                    frontCovers += 1
                } else if artwork == "other" {
                    otherArtwork += 1
                } else if row.GetProperty("sidecar").GetString() != nil {
                    sidecarOnly += 1
                } else {
                    noArtwork += 1
                }
                if row.GetProperty("lowBitrateReview").GetBoolean() {
                    lowBitrate += 1
                }
                if row.GetProperty("parserWarning").GetBoolean() {
                    parserWarnings += 1
                }
            }
            if !summary {
                throw InvalidDataException("Missing final scan summary; the inventory is incomplete.")
            }

            audit.Tracks = tracks
            audit.Bytes = bytes
            audit.Unreadable = unreadable
            audit.DirectoryErrors = directoryErrors
            for entry in formats {
                audit.Formats.Add(AuditCount(entry.Key, entry.Value))
            }
            audit.Findings.Add(AuditCount("Embedded front cover", frontCovers))
            audit.Findings.Add(AuditCount("Other embedded artwork", otherArtwork))
            audit.Findings.Add(AuditCount("No embedded artwork; same-folder candidate", sidecarOnly))
            audit.Findings.Add(AuditCount("Neither embedded artwork nor named sidecar", noArtwork))
            audit.Findings.Add(AuditCount("Low-bitrate review", lowBitrate))
            audit.Findings.Add(AuditCount("Parser warnings", parserWarnings))
            for name in textTags {
                audit.Findings.Add(AuditCount("Missing `" + name + "`", missing[name]))
            }
            for name in numericTags {
                audit.Findings.Add(AuditCount("No `" + name + "`", missing[name]))
            }
            return audit
        }
    }

    func Markdown() string {
        let sb = StringBuilder()
        sb.AppendLine("# Kona library audit")
        sb.AppendLine()
        sb.AppendFormat(
            "{0:N0} readable audio files ({1:N2} GiB), {2:N0} audio errors, {3:N0} directory errors.",
            Tracks,
            float64(Bytes) / 1073741824.0,
            Unreadable,
            DirectoryErrors
        )
        sb.AppendLine()
        sb.AppendFormat("{0:N0} other files and {1:N0} skipped entries.", OtherFiles, SkippedEntries)
        sb.AppendLine()
        sb.AppendLine()
        sb.AppendLine("| Readable format | Tracks |")
        sb.AppendLine("| --- | ---: |")
        for row in Formats {
            sb.AppendFormat("| {0} | {1:N0} |", row.Label, row.Tracks)
            sb.AppendLine()
        }
        sb.AppendLine()
        sb.AppendLine("| Finding | Tracks |")
        sb.AppendLine("| --- | ---: |")
        for row in Findings {
            sb.AppendFormat("| {0} | {1:N0} |", row.Label, row.Tracks)
            sb.AppendLine()
        }
        sb.AppendLine()
        sb.AppendLine(
            "Counts overlap except for the four artwork rows. Untagged disc numbers can be normal on single-disc albums. Sidecar images and cloud upgrade eligibility have not been verified."
        )
        return sb.ToString()
    }
}
