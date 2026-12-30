package Kona.Cli.Host

import System
import System.Collections.Generic
import System.IO
import System.Text.Json

func Summarize(path string) int32 {
    try {
        WriteReport(path)
        return 0
    } catch (e Exception) when(
        e is InvalidDataException ||
            e is JsonException ||
            e is KeyNotFoundException ||
            e is InvalidOperationException ||
            e is FormatException
    ) {
        Console.Error.WriteLine("Invalid inventory: " + e.Message)
        return 2
    }
}

func WriteReport(path string) {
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
    var other = 0
    var skipped = 0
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
            other = row.GetProperty("otherFiles").GetInt32()
            skipped = row.GetProperty("skippedEntries").GetInt32()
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

    Console.WriteLine("# Kona library audit")
    Console.WriteLine()
    Console.WriteLine(
        "{0:N0} readable audio files ({1:N2} GiB), {2:N0} audio errors, {3:N0} directory errors.",
        tracks,
        float64(bytes) / 1073741824.0,
        unreadable,
        directoryErrors
    )
    Console.WriteLine("{0:N0} other files and {1:N0} skipped entries.", other, skipped)
    Console.WriteLine()
    Console.WriteLine("| Readable format | Tracks |")
    Console.WriteLine("| --- | ---: |")
    for entry in formats {
        PrintCount(entry.Key, entry.Value)
    }
    Console.WriteLine()
    Console.WriteLine("| Finding | Tracks |")
    Console.WriteLine("| --- | ---: |")
    PrintCount("Embedded front cover", frontCovers)
    PrintCount("Other embedded artwork", otherArtwork)
    PrintCount("No embedded artwork; same-folder candidate", sidecarOnly)
    PrintCount("Neither embedded artwork nor named sidecar", noArtwork)
    PrintCount("Low-bitrate review", lowBitrate)
    PrintCount("Parser warnings", parserWarnings)
    for name in textTags {
        PrintCount("Missing `" + name + "`", missing[name])
    }
    for name in numericTags {
        PrintCount("No `" + name + "`", missing[name])
    }
    Console.WriteLine()
    Console.WriteLine(
        "Counts overlap except for the four artwork rows. Untagged disc numbers can be normal on single-disc albums. Sidecar images and cloud upgrade eligibility have not been verified."
    )
}

func PrintCount(label string, count int32) {
    Console.WriteLine("| {0} | {1:N0} |", label, count)
}
