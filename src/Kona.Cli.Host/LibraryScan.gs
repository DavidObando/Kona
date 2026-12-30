package Kona.Cli.Host

import System
import System.Collections.Generic
import System.IO
import System.Text.Json
import System.Threading
import System.Threading.Tasks

data class ScanHeader(Type string, SchemaVersion int32, Root string)

data class ScanError(Type string, Path string, Message string)

data class ScanJob(File FileInfo, Path string, Extension string, Sidecar string?)

enum FileOutcome {
    Track,
    AudioError,
    Other,
    Skipped
}

data class ScanSummary(
    Type string,
    Tracks int32,
    Unreadable int32,
    DirectoryErrors int32,
    OtherFiles int32,
    SkippedEntries int32
)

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

func Scan(root DirectoryInfo, jobs int32) int32 {
    let options = JsonSerializerOptions()
    options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    Console.WriteLine(JsonSerializer.Serialize(ScanHeader("header", 1, root.FullName), options))

    let pending = Stack[DirectoryInfo]()
    pending.Push(root)
    var tracks = 0
    var unreadable = 0
    var directoryErrors = 0
    var other = 0
    var skipped = 0
    let batchSize = jobs * 8
    let batch = List[ScanJob](batchSize)
    let parallel = ParallelOptions(){MaxDegreeOfParallelism = jobs}
    let scanBatch = func () {
        Parallel.For(
            0,
            batch.Count,
            parallel,
            (i int32) -> {
                let job = batch[i]
                let row = ReadJob(job, options)
                if row.Json != nil {
                    Console.WriteLine(row.Json)
                }
                if row.Outcome == FileOutcome.Track {
                    Interlocked.Increment(&tracks)
                } else if row.Outcome == FileOutcome.AudioError {
                    Interlocked.Increment(&unreadable)
                } else if row.Outcome == FileOutcome.Other {
                    Interlocked.Increment(&other)
                } else {
                    Interlocked.Increment(&skipped)
                }
            }
        )
        batch.Clear()
        Console.Error.WriteLine("Scanned {0} audio files...", tracks + unreadable)
    }
    while pending.Count > 0 {
        let directory = pending.Pop()
        var entries[]FileSystemInfo
        try {
            entries = directory.GetFileSystemInfos()
        } catch (e IOException) {
            directoryErrors += 1
            Console.WriteLine(
                JsonSerializer.Serialize(
                    ScanError("directoryError", Path.GetRelativePath(root.FullName, directory.FullName), e.Message),
                    options
                )
            )
            continue
        } catch (e UnauthorizedAccessException) {
            directoryErrors += 1
            Console.WriteLine(
                JsonSerializer.Serialize(
                    ScanError("directoryError", Path.GetRelativePath(root.FullName, directory.FullName), e.Message),
                    options
                )
            )
            continue
        }

        var sidecar string? = nil
        for entry in entries {
            if entry is FileInfo && IsCover(entry.Name) && !SkipEntry(entry) {
                if sidecar == nil || String.CompareOrdinal(entry.Name, sidecar) < 0 {
                    sidecar = entry.Name
                }
            }
        }

        for entry in entries {
            if entry.Name.StartsWith(".", StringComparison.Ordinal) {
                skipped += 1
                continue
            }
            if entry is DirectoryInfo child {
                if SkipEntry(child) {
                    skipped += 1
                } else {
                    pending.Push(child)
                }
                continue
            }
            if entry is FileInfo file {
                batch.Add(
                    ScanJob(
                        file,
                        Path.GetRelativePath(root.FullName, file.FullName),
                        file.Extension.ToLowerInvariant(),
                        sidecar
                    )
                )
                if batch.Count == batchSize {
                    scanBatch()
                }
            }
        }
    }
    if batch.Count > 0 {
        scanBatch()
    }

    Console.WriteLine(
        JsonSerializer.Serialize(ScanSummary("summary", tracks, unreadable, directoryErrors, other, skipped), options)
    )
    Console.Error.WriteLine(
        "{0} inventoried; {1} audio errors; {2} directory errors.",
        tracks,
        unreadable,
        directoryErrors
    )
    return directoryErrors > 0 ? 1 : 0
}

func ReadJob(job ScanJob, options JsonSerializerOptions)(Json string?, Outcome FileOutcome) {
    if SkipEntry(job.File) {
        return (nil, FileOutcome.Skipped)
    }
    if !IsAudio(job.Extension) {
        return (nil, FileOutcome.Other)
    }
    try {
        return (
            JsonSerializer.Serialize(ReadTrack(job.File, job.Path, job.Extension, job.Sidecar), options),
            FileOutcome.Track
        )
    } catch (e Exception) when(
        e is IOException ||
            e is UnauthorizedAccessException ||
            e is InvalidDataException ||
            e is TagLib.CorruptFileException ||
            e is TagLib.UnsupportedFormatException ||
            e is ArgumentException ||
            e is OverflowException ||
            e is IndexOutOfRangeException
    ) {
        return (JsonSerializer.Serialize(ScanError("audioError", job.Path, e.Message), options), FileOutcome.AudioError)
    }
}

func SkipEntry(entry FileSystemInfo) bool {
    return entry.Name.StartsWith(".", StringComparison.Ordinal) || (entry.Attributes & FileAttributes.ReparsePoint) != 0
}

func IsAudio(ext string) bool {
    return ext == ".mp3" ||
        ext == ".m4a" ||
        ext == ".m4b" ||
        ext == ".m4p" ||
        ext == ".aac" ||
        ext == ".flac" ||
        ext == ".wav" ||
        ext == ".aiff" ||
        ext == ".aif" ||
        ext == ".ogg" ||
        ext == ".oga" ||
        ext == ".opus" ||
        ext == ".wma" ||
        ext == ".ape" ||
        ext == ".wv" ||
        ext == ".mpc" ||
        ext == ".mp2" ||
        ext == ".aifc" ||
        ext == ".alac" ||
        ext == ".mka" ||
        ext == ".dsf" ||
        ext == ".dff" ||
        ext == ".ac3" ||
        ext == ".amr"
}

func IsCover(name string) bool {
    let ext = Path.GetExtension(name).ToLowerInvariant()
    if ext != ".jpg" && ext != ".jpeg" && ext != ".png" && ext != ".webp" {
        return false
    }
    let stem = Path.GetFileNameWithoutExtension(name).ToLowerInvariant()
    return stem == "cover" || stem == "folder" || stem == "front" || stem == "albumart"
}
